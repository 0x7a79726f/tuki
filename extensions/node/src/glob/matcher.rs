//! The `Minimatch` class from `src/index.ts` in minimatch as bundled with Node.js
//! v24.22.1, limited to the options Node uses.

use std::collections::HashSet;

use libjs_sys::libregex_compiler::ast::Flags;
use libjs_sys::libregex_rust::{regex::Regex, vm::VmResult};

use super::{
    GlobError, MAX_PATTERN_LENGTH, Units,
    ast::{Ast, Segment},
    brace::brace_expand,
    to_lower_case, units,
};

const SLASH: u16 = b'/' as u16;
const BACKSLASH: u16 = b'\\' as u16;
const STAR: u16 = b'*' as u16;
const QUESTION: u16 = b'?' as u16;
const DOT: u16 = b'.' as u16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Options {
    /// `platform: 'win32'`.
    pub windows: bool,
    pub nocase: bool,
    /// When set, only segments with glob syntax ignore case.
    pub nocase_magic_only: bool,
}

/// minimatch's `maxGlobstarRecursion` default.
const MAX_GLOBSTAR_RECURSION: usize = 200;

/// One segment of a compiled pattern.
pub enum Part {
    Literal(Units),
    Globstar,
    Pattern(Test),
}

impl Part {
    fn is_globstar(&self) -> bool {
        matches!(self, Self::Globstar)
    }
}

/// The parts between two globstars, and the last file index where they may start.
struct Section<'a> {
    parts: &'a [Part],
    last_start: isize,
}

/// `#matchGlobStarBodySections()` returns `false` when the caller may keep trying
/// later positions and `null` when it must give up.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SectionMatch {
    Matched,
    Failed,
    Exhausted,
}

/// How a magic segment is tested. Upstream replaces `RegExp.prototype.test` with
/// these functions for common shapes and never runs the regular expression.
pub enum Test {
    Star,
    StarExtension {
        extension: Units,
        nocase: bool,
    },
    Questions {
        length: usize,
        extension: Units,
        nocase: bool,
    },
    StarDotStar,
    DotStar,
    Regex(Box<Regex>),
}

fn starts_with_dot(text: &[u16]) -> bool {
    text.first() == Some(&DOT)
}

fn ends_with(text: &[u16], suffix: &[u16], nocase: bool) -> bool {
    if !nocase {
        return text.ends_with(suffix);
    }

    // `suffix` is already lowercase.
    to_lower_case(text).ends_with(suffix)
}

impl Test {
    fn matches(&self, name: &[u16]) -> Result<bool, GlobError> {
        let matched = match self {
            Self::Star => !name.is_empty() && !starts_with_dot(name),
            Self::StarExtension { extension, nocase } => {
                !starts_with_dot(name) && ends_with(name, extension, *nocase)
            }
            Self::Questions {
                length,
                extension,
                nocase,
            } => {
                name.len() == *length
                    && !starts_with_dot(name)
                    && (extension.is_empty() || ends_with(name, extension, *nocase))
            }
            Self::StarDotStar => !starts_with_dot(name) && name.contains(&DOT),
            Self::DotStar => name != [DOT] && name != [DOT, DOT] && starts_with_dot(name),
            Self::Regex(regex) => match regex.test(name, 0) {
                VmResult::Match => true,
                VmResult::NoMatch => false,
                VmResult::LimitExceeded | VmResult::Interrupted => {
                    return Err(GlobError::BacktrackLimit);
                }
            },
        };

        Ok(matched)
    }
}

/// The text after leading `prefix` units, when the rest has none of `+@!?*[(`.
fn after_run(pattern: &[u16], prefix: u16) -> Option<&[u16]> {
    let run = pattern.iter().take_while(|&&unit| unit == prefix).count();

    if run == 0 {
        return None;
    }

    let rest = &pattern[run..];
    let plain = rest
        .iter()
        .all(|unit| !"+@!?*[(".encode_utf16().any(|special| special == *unit));

    plain.then_some(rest)
}

/// The fast test upstream picks in `parse()`, if any. Node never sets `dot`.
fn fast_test(pattern: &[u16], nocase: bool) -> Option<Test> {
    let lower = |text: &[u16]| {
        if nocase {
            to_lower_case(text)
        } else {
            text.to_vec()
        }
    };

    if pattern.iter().all(|&unit| unit == STAR) {
        return Some(Test::Star);
    }

    if let Some(extension) = after_run(pattern, STAR) {
        return Some(Test::StarExtension {
            extension: lower(extension),
            nocase,
        });
    }

    if let Some(extension) = after_run(pattern, QUESTION) {
        return Some(Test::Questions {
            length: pattern.len(),
            extension: lower(extension),
            nocase,
        });
    }

    let stars = |text: &[u16]| !text.is_empty() && text.iter().all(|&unit| unit == STAR);

    if let Some(dot) = pattern.iter().position(|&unit| unit == DOT)
        && stars(&pattern[..dot])
        && stars(&pattern[dot + 1..])
    {
        return Some(Test::StarDotStar);
    }

    if pattern.first() == Some(&DOT) && stars(&pattern[1..]) {
        return Some(Test::DotStar);
    }

    None
}

/// Rewrites non-ASCII code units as escapes, like `parse_regex_pattern()` in LibJS's
/// `regexp_object.rs` does before compiling a `RegExp`. LibRegex would otherwise read a
/// lone surrogate in the pattern as U+FFFD.
fn escape_non_ascii(pattern: &[u16], unicode: bool) -> Units {
    let mut escaped = Units::with_capacity(pattern.len());
    let mut after_backslash = false;
    let mut index = 0;

    while index < pattern.len() {
        let unit = pattern[index];

        index += 1;

        if unit < 0x80 {
            escaped.push(unit);
            after_backslash = unit == BACKSLASH && !after_backslash;
            continue;
        }

        // An escaped non-ASCII unit already stands for itself, so the backslash is reused.
        if !after_backslash {
            escaped.push(BACKSLASH);
        }

        after_backslash = false;

        let low = pattern.get(index).copied();
        let pair = (0xd800..0xdc00).contains(&unit)
            && low.is_some_and(|low| (0xdc00..0xe000).contains(&low));
        let text = match (unicode, low) {
            (true, Some(low)) if pair => {
                index += 1;

                let code_point =
                    0x10000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);

                format!("u{{{code_point:x}}}")
            }
            (true, _) => format!("u{{{unit:04x}}}"),
            (false, _) => format!("u{unit:04x}"),
        };

        escaped.extend(text.encode_utf16());
    }

    escaped
}

fn compile_regex(source: &[u16], nocase: bool, unicode: bool) -> Result<Box<Regex>, GlobError> {
    let mut anchored = units("^");

    anchored.extend_from_slice(source);
    anchored.push(u16::from(b'$'));

    let flags = Flags {
        ignore_case: nocase,
        unicode,
        ..Flags::default()
    };

    Regex::compile_utf16(&escape_non_ascii(&anchored, unicode), flags, |error| {
        let flags = match (nocase, unicode) {
            (true, true) => "iu",
            (true, false) => "i",
            (false, true) => "u",
            (false, false) => "",
        };

        GlobError::Syntax(format!(
            "Invalid regular expression: /{}/{flags}: {error}",
            String::from_utf16_lossy(&anchored),
        ))
    })
    .map(Box::new)
}

/// `/^[a-z]:$/i`.
fn is_drive(text: &[u16]) -> bool {
    match text {
        [letter, colon] => {
            *colon == u16::from(b':') && *letter < 0x80 && (*letter as u8).is_ascii_alphabetic()
        }
        _ => false,
    }
}

/// `/^[a-z]:/i`.
fn starts_with_drive(text: &[u16]) -> bool {
    text.len() >= 2 && is_drive(&text[..2])
}

/// minimatch's `globMagic`: `/[?*]|[+@!]\(.*?\)|\[|\]/`.
fn has_glob_magic(text: &[u16]) -> bool {
    for (index, &unit) in text.iter().enumerate() {
        if matches!(unit, 0x3f | 0x2a | 0x5b | 0x5d) {
            return true;
        }

        if matches!(unit, 0x2b | 0x40 | 0x21) && text.get(index + 1) == Some(&u16::from(b'(')) {
            let rest = &text[index + 2..];
            let closed = rest
                .iter()
                .take_while(|&&unit| !super::is_line_terminator(unit))
                .any(|&unit| unit == u16::from(b')'));

            if closed {
                return true;
            }
        }
    }

    false
}

/// `p.split(/\/+/)`.
fn split_slashes(text: &[u16]) -> Vec<Units> {
    let mut parts = Vec::new();
    let mut current = Units::new();
    let mut index = 0;

    while index < text.len() {
        if text[index] == SLASH {
            parts.push(std::mem::take(&mut current));

            while text.get(index) == Some(&SLASH) {
                index += 1;
            }

            continue;
        }

        current.push(text[index]);
        index += 1;
    }

    parts.push(current);
    parts
}

fn is(text: &[u16], expected: &str) -> bool {
    text.iter().copied().eq(expected.encode_utf16())
}

pub struct Matcher {
    options: Options,
    empty: bool,
    set: Vec<Vec<Part>>,
    glob_parts: Vec<Vec<Units>>,
}

impl Matcher {
    pub fn new(pattern: &[u16], options: Options) -> Result<Self, GlobError> {
        if pattern.len() > MAX_PATTERN_LENGTH {
            return Err(GlobError::PatternTooLong);
        }

        // `windowsPathsNoEscape` turns every backslash into a separator.
        let pattern: Units = pattern
            .iter()
            .map(|&unit| if unit == BACKSLASH { SLASH } else { unit })
            .collect();
        let mut matcher = Self {
            options,
            empty: pattern.is_empty(),
            set: Vec::new(),
            glob_parts: Vec::new(),
        };

        if matcher.empty {
            return Ok(matcher);
        }

        let mut glob_set: Vec<Units> = Vec::new();
        let mut seen = HashSet::new();

        for expanded in brace_expand(&pattern)? {
            if seen.insert(expanded.clone()) {
                glob_set.push(expanded);
            }
        }

        let raw_parts: Vec<Vec<Units>> = glob_set
            .iter()
            .map(|glob| matcher.slash_split(glob))
            .collect();

        matcher.glob_parts = second_phase(first_phase(raw_parts));

        let windows_no_magic_root = options.windows && options.nocase;
        let mut set = Vec::with_capacity(matcher.glob_parts.len());

        for parts in &matcher.glob_parts {
            let mut literal_prefix = 0;

            if windows_no_magic_root {
                let part = |index: usize| parts.get(index).map(Vec::as_slice);
                let is_unc = part(0) == Some(&[])
                    && part(1) == Some(&[])
                    && (part(2).is_some_and(|part| is(part, "?"))
                        || !part(2).is_some_and(has_glob_magic))
                    && !part(3).is_some_and(has_glob_magic);

                if is_unc {
                    literal_prefix = 4;
                } else if starts_with_drive(&parts[0]) {
                    literal_prefix = 1;
                }
            }

            let mut compiled = Vec::with_capacity(parts.len());

            for (index, part) in parts.iter().enumerate() {
                if index < literal_prefix {
                    compiled.push(Part::Literal(part.clone()));
                } else {
                    compiled.push(parse(part, options)?);
                }
            }

            set.push(compiled);
        }

        if options.windows {
            for (index, parts) in set.iter_mut().enumerate() {
                let fix = parts.len() > 3
                    && matches!(&parts[0], Part::Literal(text) if text.is_empty())
                    && matches!(&parts[1], Part::Literal(text) if text.is_empty())
                    && matcher.glob_parts[index]
                        .get(2)
                        .is_some_and(|part| is(part, "?"))
                    && matches!(&parts[3], Part::Literal(text) if is_drive(text));

                if fix {
                    parts[2] = Part::Literal(units("?"));
                }
            }
        }

        matcher.set = set;

        Ok(matcher)
    }

    pub fn sets(&self) -> &[Vec<Part>] {
        &self.set
    }

    pub fn glob_parts(&self) -> &[Vec<Units>] {
        &self.glob_parts
    }

    fn slash_split(&self, text: &[u16]) -> Vec<Units> {
        let unc = self.options.windows
            && text.starts_with(&[SLASH, SLASH])
            && text.get(2).is_some_and(|&unit| unit != SLASH);

        if unc {
            let mut parts = vec![Units::new()];

            parts.extend(split_slashes(text));
            return parts;
        }

        split_slashes(text)
    }

    /// `Minimatch.prototype.match()` without `partial`.
    pub fn matches(&self, path: &[u16]) -> Result<bool, GlobError> {
        if self.empty {
            return Ok(path.is_empty());
        }

        let path: Units = if self.options.windows {
            path.iter()
                .map(|&unit| if unit == BACKSLASH { SLASH } else { unit })
                .collect()
        } else {
            path.to_vec()
        };
        let file = self.slash_split(&path);

        for pattern in &self.set {
            if self.match_pattern(&file, pattern)? {
                return Ok(true);
            }
        }

        Ok(false)
    }

    /// Tests one name against one part of a set, like `Pattern.test()` in Node's
    /// lib/internal/fs/glob.js.
    pub fn test_part(&self, set: usize, index: usize, name: &[u16]) -> Result<bool, GlobError> {
        match self.set.get(set).and_then(|parts| parts.get(index)) {
            None => Ok(false),
            Some(Part::Globstar) => Ok(true),
            Some(Part::Literal(text)) => Ok(text == name),
            Some(Part::Pattern(test)) => test.matches(name),
        }
    }

    /// `matchOne()` without `partial`: finds a shared drive on Windows, normalizes the
    /// file's parts, and dispatches to the globstar or plain algorithm.
    fn match_pattern(&self, file: &[Units], pattern: &[Part]) -> Result<bool, GlobError> {
        let mut file_start = 0;
        let mut pattern_start = 0;
        // Upstream overwrites a matching drive in the pattern with the file's spelling.
        let mut drive: Option<Units> = None;

        if self.options.windows {
            let literal = |index: usize| match pattern.get(index) {
                Some(Part::Literal(text)) => Some(text.as_slice()),
                _ => None,
            };
            let file_part = |index: usize| file.get(index).map(Vec::as_slice);
            let file_drive = file_part(0).is_some_and(is_drive);
            let file_unc = !file_drive
                && file_part(0) == Some(&[])
                && file_part(1) == Some(&[])
                && file_part(2).is_some_and(|part| is(part, "?"))
                && file_part(3).is_some_and(is_drive);
            let pattern_drive = literal(0).is_some_and(is_drive);
            let pattern_unc = !pattern_drive
                && literal(0) == Some(&[])
                && literal(1) == Some(&[])
                && literal(2).is_some_and(|part| is(part, "?"))
                && literal(3).is_some_and(is_drive);
            let file_index = if file_unc {
                Some(3)
            } else if file_drive {
                Some(0)
            } else {
                None
            };
            let pattern_index = if pattern_unc {
                Some(3)
            } else if pattern_drive {
                Some(0)
            } else {
                None
            };

            if let (Some(file_index), Some(pattern_index)) = (file_index, pattern_index) {
                let file_drive = file[file_index].as_slice();
                let pattern_drive = literal(pattern_index).unwrap_or_default();

                if to_lower_case(file_drive) == to_lower_case(pattern_drive) {
                    drive = Some(file_drive.to_vec());
                    file_start = file_index;
                    pattern_start = pattern_index;
                }
            }
        }

        let file = level_two_file_optimize(file.to_vec(), self.options.windows);
        let drive = drive.as_deref();

        if pattern.iter().any(Part::is_globstar) {
            return self.match_globstar(&file, pattern, file_start, pattern_start, drive);
        }

        let drive = drive.map(|spelling| (pattern_start, spelling));

        self.match_one(&file, pattern, file_start, pattern_start, drive)
    }

    /// `#matchGlobstar()`: matches the parts before the first and after the last `**`,
    /// then the sections between globstars.
    fn match_globstar(
        &self,
        file: &[Units],
        pattern: &[Part],
        mut file_index: usize,
        pattern_index: usize,
        drive: Option<&[u16]>,
    ) -> Result<bool, GlobError> {
        let Some(first) = pattern[pattern_index..].iter().position(Part::is_globstar) else {
            let drive = drive.map(|spelling| (pattern_index, spelling));

            return self.match_one(file, pattern, file_index, pattern_index, drive);
        };
        let first = first + pattern_index;
        let last = pattern.iter().rposition(Part::is_globstar).unwrap_or(first);
        let head = &pattern[pattern_index..first];
        let body = if last > first {
            &pattern[first + 1..last]
        } else {
            &[]
        };
        let tail = &pattern[last + 1..];

        if !head.is_empty() {
            let start = file_index.min(file.len());
            let end = (file_index + head.len()).min(file.len());
            let drive = drive.map(|spelling| (0, spelling));

            if !self.match_one(&file[start..end], head, 0, 0, drive)? {
                return Ok(false);
            }

            file_index += head.len();
        }

        let mut tail_match = 0;

        if !tail.is_empty() {
            if tail.len() + file_index > file.len() {
                return Ok(false);
            }

            let tail_start = file.len() - tail.len();

            if self.match_one(file, tail, tail_start, 0, None)? {
                tail_match = tail.len();
            } else {
                // A trailing slash leaves an empty last part that the tail may skip.
                let trailing_slash = file.last().is_some_and(Vec::is_empty);

                if !trailing_slash || file_index + tail.len() == file.len() {
                    return Ok(false);
                }

                if !self.match_one(file, tail, tail_start - 1, 0, None)? {
                    return Ok(false);
                }

                tail_match = tail.len() + 1;
            }
        }

        let file_length = file.len() - tail_match;

        if body.is_empty() {
            let rest = file.get(file_index..file_length).unwrap_or_default();

            if rest.iter().any(|name| starts_with_dot(name)) {
                return Ok(false);
            }

            return Ok(tail_match > 0 || !rest.is_empty());
        }

        let sections: Vec<&[Part]> = body.split(Part::is_globstar).collect();
        let mut counts_before = Vec::with_capacity(sections.len());
        let mut count = 0;

        for section in &sections {
            counts_before.push(count);
            count += section.len();
        }

        // Upstream pairs each section with the count for the mirrored position.
        let sections: Vec<Section> = sections
            .iter()
            .enumerate()
            .map(|(index, parts)| Section {
                parts,
                last_start: file_length as isize
                    - (counts_before[sections.len() - 1 - index] + parts.len()) as isize,
            })
            .collect();
        let matched = self.match_sections(file, &sections, file_index, 0, 0, tail_match > 0)?;

        Ok(matched == SectionMatch::Matched)
    }

    /// `#matchGlobStarBodySections()`.
    fn match_sections(
        &self,
        file: &[Units],
        sections: &[Section],
        mut file_index: usize,
        section_index: usize,
        globstar_depth: usize,
        saw_tail: bool,
    ) -> Result<SectionMatch, GlobError> {
        let Some(section) = sections.get(section_index) else {
            let rest = file.get(file_index..).unwrap_or_default();

            if rest.iter().any(|name| starts_with_dot(name)) {
                return Ok(SectionMatch::Failed);
            }

            if saw_tail || !rest.is_empty() {
                return Ok(SectionMatch::Matched);
            }

            return Ok(SectionMatch::Failed);
        };

        while file_index as isize <= section.last_start {
            let end = (file_index + section.parts.len()).min(file.len());
            let matched = self.match_one(&file[..end], section.parts, file_index, 0, None)?;

            if matched && globstar_depth < MAX_GLOBSTAR_RECURSION {
                let result = self.match_sections(
                    file,
                    sections,
                    file_index + section.parts.len(),
                    section_index + 1,
                    globstar_depth + 1,
                    saw_tail,
                )?;

                if result != SectionMatch::Failed {
                    return Ok(result);
                }
            }

            // Upstream would throw reading past the end. Section bounds prevent that.
            let Some(name) = file.get(file_index) else {
                break;
            };

            if starts_with_dot(name) {
                return Ok(SectionMatch::Failed);
            }

            file_index += 1;
        }

        Ok(SectionMatch::Exhausted)
    }

    /// `#matchOne()`: compares parts one by one from the given positions. `drive`
    /// replaces the literal at one pattern index.
    fn match_one(
        &self,
        file: &[Units],
        pattern: &[Part],
        file_index: usize,
        pattern_index: usize,
        drive: Option<(usize, &[u16])>,
    ) -> Result<bool, GlobError> {
        let mut file_index = file_index;
        let mut pattern_index = pattern_index;

        while file_index < file.len() && pattern_index < pattern.len() {
            let name = &file[file_index];

            match &pattern[pattern_index] {
                Part::Globstar => return Ok(false),
                Part::Literal(text) => {
                    let expected = match drive {
                        Some((index, spelling)) if index == pattern_index => spelling,
                        _ => text.as_slice(),
                    };

                    if name.as_slice() != expected {
                        return Ok(false);
                    }
                }
                Part::Pattern(test) => {
                    if !test.matches(name)? {
                        return Ok(false);
                    }
                }
            }

            file_index += 1;
            pattern_index += 1;
        }

        if pattern_index == pattern.len() {
            let exhausted = file_index == file.len();
            let trailing_slash = file_index + 1 == file.len() && file[file_index].is_empty();

            return Ok(exhausted || trailing_slash);
        }

        // The file ran out first. Node never matches partially.
        Ok(false)
    }
}

/// `Minimatch.prototype.parse()` for one segment.
fn parse(pattern: &[u16], options: Options) -> Result<Part, GlobError> {
    if is(pattern, "**") {
        return Ok(Part::Globstar);
    }

    if pattern.is_empty() {
        return Ok(Part::Literal(Units::new()));
    }

    let fast = fast_test(pattern, options.nocase);
    let mut ast = Ast::from_glob(pattern, options.nocase, options.nocase_magic_only)?;

    match ast.build_segment() {
        Segment::Literal(text) => Ok(Part::Literal(text)),
        Segment::Pattern { source, unicode } => match fast {
            Some(test) => Ok(Part::Pattern(test)),
            None => Ok(Part::Pattern(Test::Regex(compile_regex(
                &source,
                options.nocase,
                unicode,
            )?))),
        },
    }
}

fn is_special_part(part: &[u16]) -> bool {
    is(part, ".") || is(part, "..") || is(part, "**")
}

/// Removes `name/..` pairs like upstream's `dd` loops. Returns whether anything changed.
/// The first preprocessing phase keeps a `.` in `a/../**` and never leaves the parts
/// empty. File paths on Windows keep `C:/..`.
fn remove_parent_references(parts: &mut Vec<Units>, first_phase: bool, windows: bool) -> bool {
    let mut changed = false;
    let mut search: isize = 0;

    loop {
        let start = (search + 1) as usize;
        let Some(found) = parts.iter().skip(start).position(|part| is(part, "..")) else {
            return changed;
        };
        let found = found + start;
        // After a removal the search restarts at 0, where upstream reads `parts[-1]`.
        let removable = found.checked_sub(1).is_some_and(|index| {
            let previous = &parts[index];
            let keeps_drive = !first_phase && windows && is_drive(previous);

            !previous.is_empty() && !is_special_part(previous) && !keeps_drive
        });

        if !removable {
            search = found as isize;
            continue;
        }

        changed = true;

        let need_dot =
            first_phase && found == 1 && parts.get(found + 1).is_some_and(|part| is(part, "**"));

        parts.drain(found - 1..=found);

        if need_dot {
            parts.insert(found - 1, units("."));
        }

        if first_phase && parts.is_empty() {
            parts.push(Units::new());
        }

        search = found as isize - 2;
    }
}

/// Removes empty and `.` parts after the first one, keeping a leading `//`.
fn remove_empty_parts(parts: &mut Vec<Units>) -> bool {
    let mut changed = false;
    let mut index = 1;

    while parts.len() > 1 && index < parts.len() - 1 {
        let part = &parts[index];

        if index == 1 && part.is_empty() && parts[0].is_empty() {
            index += 1;
            continue;
        }

        if part.is_empty() || is(part, ".") {
            changed = true;
            parts.remove(index);
            continue;
        }

        index += 1;
    }

    if parts.len() == 2 && is(&parts[0], ".") && (is(&parts[1], ".") || parts[1].is_empty()) {
        changed = true;
        parts.pop();
    }

    changed
}

/// `levelTwoFileOptimize()`, applied to the file's parts before matching.
fn level_two_file_optimize(mut parts: Vec<Units>, windows: bool) -> Vec<Units> {
    loop {
        let mut changed = remove_empty_parts(&mut parts);

        changed |= remove_parent_references(&mut parts, false, windows);

        if !changed {
            break;
        }
    }

    if parts.is_empty() {
        parts.push(Units::new());
    }

    parts
}

/// `firstPhasePreProcess()`: collapses `**/**`, removes `.` and empty parts, resolves
/// `name/..`, and splits `**/../a/b` into two patterns.
fn first_phase(mut glob_parts: Vec<Vec<Units>>) -> Vec<Vec<Units>> {
    loop {
        let mut changed = false;
        let mut pattern = 0;

        // Upstream iterates with `for...of`, which also visits patterns pushed meanwhile.
        while pattern < glob_parts.len() {
            let mut globstar: isize = -1;

            loop {
                let start = (globstar + 1) as usize;
                let parts = &mut glob_parts[pattern];
                let Some(found) = parts.iter().skip(start).position(|part| is(part, "**")) else {
                    break;
                };
                let found = found + start;
                let mut last = found;

                while parts.get(last + 1).is_some_and(|part| is(part, "**")) {
                    last += 1;
                }

                if last > found {
                    parts.drain(found + 1..=last);
                }

                globstar = found as isize;

                let next = parts.get(found + 1);
                let first = parts.get(found + 2);
                let second = parts.get(found + 3);

                if !next.is_some_and(|part| is(part, "..")) {
                    continue;
                }

                let usable = |part: Option<&Units>| {
                    part.is_some_and(|part| !part.is_empty() && !is(part, ".") && !is(part, ".."))
                };

                if !usable(first) || !usable(second) {
                    continue;
                }

                changed = true;
                parts.remove(found);

                let mut other = parts.clone();

                other[found] = units("**");
                glob_parts.push(other);
                globstar -= 1;
            }

            let parts = &mut glob_parts[pattern];

            changed |= remove_empty_parts(parts);
            changed |= remove_parent_references(parts, true, false);
            pattern += 1;
        }

        if !changed {
            return glob_parts;
        }
    }
}

/// `partsMatch()` with `emptyGSMatch` and without `dot`.
fn parts_match(a: &[Units], b: &[Units]) -> Option<Vec<Units>> {
    let globstar = units("**");
    let star = units("*");
    let mut a_index = 0;
    let mut b_index = 0;
    let mut result = Vec::new();
    let mut which = None;

    while a_index < a.len() && b_index < b.len() {
        let left = &a[a_index];
        let right = &b[b_index];

        if left == right {
            result.push(left.clone());
            a_index += 1;
            b_index += 1;
        } else if *left == globstar && a.get(a_index + 1) == Some(right) {
            result.push(left.clone());
            a_index += 1;
        } else if *right == globstar && b.get(b_index + 1) == Some(left) {
            result.push(right.clone());
            b_index += 1;
        } else if *left == star
            && !right.is_empty()
            && !starts_with_dot(right)
            && *right != globstar
        {
            if which == Some('b') {
                return None;
            }

            which = Some('a');
            result.push(left.clone());
            a_index += 1;
            b_index += 1;
        } else if *right == star && !left.is_empty() && !starts_with_dot(left) && *left != globstar
        {
            if which == Some('a') {
                return None;
            }

            which = Some('b');
            result.push(right.clone());
            a_index += 1;
            b_index += 1;
        } else {
            return None;
        }
    }

    (a.len() == b.len()).then_some(result)
}

/// `secondPhasePreProcess()`: merges patterns that one of them already covers.
fn second_phase(mut glob_parts: Vec<Vec<Units>>) -> Vec<Vec<Units>> {
    for first in 0..glob_parts.len().saturating_sub(1) {
        for second in first + 1..glob_parts.len() {
            if let Some(matched) = parts_match(&glob_parts[first], &glob_parts[second]) {
                glob_parts[first] = Vec::new();
                glob_parts[second] = matched;
                break;
            }
        }
    }

    glob_parts.retain(|parts| !parts.is_empty());
    glob_parts
}
