//! Lexical glob matching for node:path. No filesystem traversal or regular expressions.
use std::{cell::RefCell, char};

use tuki_core::{op, values::JsString};

const SLASH: u16 = b'/' as u16;
const BACKSLASH: u16 = b'\\' as u16;
const DOT: u16 = b'.' as u16;
const STAR: u16 = b'*' as u16;
const QUESTION: u16 = b'?' as u16;
const OPEN_CLASS: u16 = b'[' as u16;
const CLOSE_CLASS: u16 = b']' as u16;
const OPEN_BRACE: u16 = b'{' as u16;
const CLOSE_BRACE: u16 = b'}' as u16;
const COMMA: u16 = b',' as u16;
const DASH: u16 = b'-' as u16;
const BANG: u16 = b'!' as u16;
const CARET: u16 = b'^' as u16;

const MAX_ALTERNATIVES: usize = 1024;
// In addition to bounding the number of alternatives, bound their combined
// size. Never retain large patterns in the thread-local one-entry cache.
const MAX_EXPANDED_UNITS: usize = 4 * 1024 * 1024;
const MAX_CACHED_UNITS: usize = 4096;
const MAX_CACHED_EXPANSION: usize = 64 * 1024;

fn separators(units: &mut [u16]) {
    for unit in units {
        if *unit == BACKSLASH {
            *unit = SLASH;
        }
    }
}

fn magic(units: &[u16]) -> bool {
    units
        .iter()
        .any(|unit| matches!(*unit, STAR | QUESTION | OPEN_CLASS))
}

fn lowercase(units: &[u16]) -> Vec<u16> {
    if let Ok(text) = String::from_utf16(units) {
        return text.to_lowercase().encode_utf16().collect();
    }

    // Preserve lone surrogates instead of replacing them with U+FFFD.
    let mut output = Vec::with_capacity(units.len());
    for value in char::decode_utf16(units.iter().copied()) {
        match value {
            Ok(value) => {
                for lower in value.to_lowercase() {
                    let mut buffer = [0; 2];
                    output.extend_from_slice(lower.encode_utf16(&mut buffer));
                }
            }
            Err(error) => output.push(error.unpaired_surrogate()),
        }
    }
    output
}

fn brace_parts(text: &[u16]) -> Option<(usize, usize, Vec<&[u16]>)> {
    let mut start = 0;
    let mut depth = 0usize;
    let mut previous = 0;
    let mut parts = Vec::new();

    for (index, &unit) in text.iter().enumerate() {
        match unit {
            OPEN_BRACE => {
                if depth == 0 {
                    start = index;
                    previous = index + 1;
                    parts.clear();
                }
                depth += 1;
            }
            COMMA if depth == 1 => {
                parts.push(&text[previous..index]);
                previous = index + 1;
            }
            CLOSE_BRACE if depth > 0 => {
                depth -= 1;
                if depth == 0 && !parts.is_empty() {
                    parts.push(&text[previous..index]);
                    return Some((start, index, parts));
                }
            }
            _ => {}
        }
    }
    None
}

fn expand(pattern: Vec<u16>) -> Option<Vec<Vec<u16>>> {
    let mut total = pattern.len();
    let mut result = vec![pattern];
    let mut index = 0;
    while index < result.len() {
        let Some((start, end, parts)) = brace_parts(&result[index]) else {
            index += 1;
            continue;
        };

        if result.len() + parts.len() - 1 > MAX_ALTERNATIVES {
            return None;
        }
        let original = &result[index];
        let fixed = start + original.len() - end - 1;
        let next_size = parts
            .iter()
            .try_fold(total - original.len(), |size, part| {
                size.checked_add(fixed)?.checked_add(part.len())
            })?;
        if next_size > MAX_EXPANDED_UNITS {
            return None;
        }
        let mut expanded = parts
            .into_iter()
            .map(|part| {
                let mut value = Vec::with_capacity(fixed + part.len());
                value.extend_from_slice(&original[..start]);
                value.extend_from_slice(part);
                value.extend_from_slice(&original[end + 1..]);
                value
            })
            .collect::<Vec<_>>();
        result[index] = expanded.swap_remove(0);
        result.extend(expanded);
        total = next_size;
    }
    Some(result)
}

fn split_parts(path: &[u16], pattern: bool) -> Vec<&[u16]> {
    let mut parts: Vec<&[u16]> = Vec::new();
    let mut start = 0;
    let mut index = 0;

    // Preserve leading and trailing empty components, but collapse slash runs.
    loop {
        if index == path.len() || path[index] == SLASH {
            let part = &path[start..index];
            if part == [DOT] && part.len() != path.len() {
                // Ignore an explicit "." within a multi-component path.
            } else if part == [DOT, DOT]
                && parts.last().is_some_and(|previous| {
                    !previous.is_empty()
                        && *previous != [DOT, DOT]
                        && (!pattern || !magic(previous))
                })
            {
                parts.pop();
            } else {
                parts.push(part);
            }
            if index == path.len() {
                break;
            }
            while index < path.len() && path[index] == SLASH {
                index += 1;
            }
            start = index;
        } else {
            index += 1;
        }
    }
    parts
}

enum Token {
    Literal(u16),
    Any,
    Star,
    Class {
        negated: bool,
        ranges: Vec<(u16, u16)>,
    },
}

impl Token {
    fn matches(&self, unit: u16) -> bool {
        match self {
            Self::Literal(value) => *value == unit,
            Self::Any => true,
            Self::Star => unreachable!("stars are handled by the matcher"),
            Self::Class { negated, ranges } => {
                ranges
                    .iter()
                    .any(|&(start, end)| start <= unit && unit <= end)
                    != *negated
            }
        }
    }
}

fn tokenize(pattern: &[u16]) -> Vec<Token> {
    let mut result = Vec::with_capacity(pattern.len());
    let mut index = 0;
    while index < pattern.len() {
        let token = match pattern[index] {
            STAR => Token::Star,
            QUESTION => Token::Any,
            OPEN_CLASS => {
                let close = pattern[index + 1..]
                    .iter()
                    .position(|&unit| unit == CLOSE_CLASS)
                    .map(|offset| index + 1 + offset);
                if let Some(close) = close.filter(|&close| close > index + 1) {
                    let mut cursor = index + 1;
                    let negated = matches!(pattern[cursor], BANG | CARET);
                    if negated {
                        cursor += 1;
                    }
                    let mut ranges = Vec::new();
                    while cursor < close {
                        let start = pattern[cursor];
                        if cursor + 2 < close && pattern[cursor + 1] == DASH {
                            ranges.push((start, pattern[cursor + 2]));
                            cursor += 3;
                        } else {
                            ranges.push((start, start));
                            cursor += 1;
                        }
                    }
                    index = close;
                    Token::Class { negated, ranges }
                } else {
                    Token::Literal(OPEN_CLASS)
                }
            }
            unit => Token::Literal(unit),
        };
        if !matches!(token, Token::Star) || !matches!(result.last(), Some(Token::Star)) {
            result.push(token);
        }
        index += 1;
    }
    result
}

enum Component {
    Globstar,
    Literal(Vec<u16>),
    Pattern {
        original: Vec<u16>,
        tokens: Vec<Token>,
        nocase: bool,
    },
}

impl Component {
    fn compile(pattern: &[u16], nocase: bool) -> Self {
        if pattern == [STAR, STAR] {
            return Self::Globstar;
        }
        if !magic(pattern) {
            return Self::Literal(pattern.to_vec());
        }
        let tokens = if nocase {
            tokenize(&lowercase(pattern))
        } else {
            tokenize(pattern)
        };
        Self::Pattern {
            original: pattern.to_vec(),
            tokens,
            nocase,
        }
    }

    fn matches(&self, text: &[u16]) -> bool {
        let Self::Pattern {
            original,
            tokens,
            nocase,
        } = self
        else {
            return match self {
                Self::Literal(literal) => literal.as_slice() == text,
                Self::Globstar => unreachable!(),
                Self::Pattern { .. } => unreachable!(),
            };
        };

        if original.as_slice() == text {
            return true;
        }
        if text.is_empty()
            || (text[0] == DOT && !matches!(original.first(), Some(&DOT) | Some(&OPEN_CLASS)))
        {
            return false;
        }
        let folded;
        let text = if *nocase {
            folded = lowercase(text);
            folded.as_slice()
        } else {
            text
        };

        // A greedy wildcard matcher only revisits the latest star. This avoids
        // exponential backtracking and the JS implementation's per-token row
        // allocations. Literal components bypass the matcher altogether.
        let mut input = 0;
        let mut token = 0;
        let mut star = None;
        let mut retry = 0;
        while input < text.len() {
            if matches!(tokens.get(token), Some(Token::Star)) {
                star = Some(token);
                retry = input;
                token += 1;
            } else if tokens
                .get(token)
                .is_some_and(|token| token.matches(text[input]))
            {
                token += 1;
                input += 1;
            } else if let Some(previous) = star {
                retry += 1;
                input = retry;
                token = previous + 1;
            } else {
                return false;
            }
        }
        tokens[token..]
            .iter()
            .all(|token| matches!(token, Token::Star))
    }
}

struct Alternative {
    raw_empty: bool,
    raw_globstar: bool,
    components: Vec<Component>,
}

impl Alternative {
    fn compile(pattern: &[u16], nocase: bool) -> Self {
        Self {
            raw_empty: pattern.is_empty(),
            raw_globstar: pattern == [STAR, STAR],
            components: split_parts(pattern, true)
                .into_iter()
                .map(|part| Component::compile(part, nocase))
                .collect(),
        }
    }

    fn matches(&self, path: &[u16], parts: &[&[u16]]) -> bool {
        let tokens = &self.components;
        if path.is_empty() || self.raw_empty {
            return path.is_empty() && (self.raw_empty || self.raw_globstar);
        }
        if tokens.is_empty() {
            return parts.is_empty();
        }

        let mut parts = parts;
        if parts.len() > 1
            && parts.last().is_some_and(|part| part.is_empty())
            && !matches!(tokens.last(), Some(Component::Globstar))
            && !matches!(tokens.last(), Some(Component::Literal(value)) if value.is_empty())
        {
            parts = &parts[..parts.len() - 1];
        }

        // Without globstars, each component has exactly one corresponding path
        // component. Avoid allocating dynamic-programming rows in that case.
        if !tokens
            .iter()
            .any(|token| matches!(token, Component::Globstar))
        {
            return tokens.len() == parts.len()
                && tokens
                    .iter()
                    .zip(parts)
                    .all(|(token, part)| token.matches(part));
        }

        // A globstar can span directory boundaries. Reuse two rows, with
        // bounded memory and no recursive or exponential backtracking.
        let mut previous = vec![false; parts.len() + 1];
        let mut current = vec![false; parts.len() + 1];
        previous[0] = true;
        for (index, token) in tokens.iter().enumerate() {
            let globstar = matches!(token, Component::Globstar);
            let terminal = globstar && index + 1 == tokens.len() && index > 0;
            current[0] = globstar && previous[0] && !terminal;
            for (i, part) in parts.iter().enumerate() {
                let j = i + 1;
                current[j] = if globstar {
                    (!terminal && previous[j])
                        || (part.first() != Some(&DOT) && (previous[j - 1] || current[j - 1]))
                } else {
                    previous[j - 1] && token.matches(part)
                };
            }
            std::mem::swap(&mut previous, &mut current);
        }
        previous[parts.len()]
    }
}

struct Compiled {
    alternatives: Vec<Alternative>,
    cacheable: bool,
}

impl Compiled {
    fn new(pattern: Vec<u16>) -> Self {
        let nocase = cfg!(any(windows, target_os = "macos"));
        let expanded = expand(pattern).unwrap_or_default();
        let cacheable = expanded.iter().map(Vec::len).sum::<usize>() <= MAX_CACHED_EXPANSION;
        let alternatives = expanded
            .iter()
            .map(|pattern| Alternative::compile(pattern, nocase))
            .collect();
        Self {
            alternatives,
            cacheable,
        }
    }

    fn matches(&self, path: &[u16]) -> bool {
        let parts = split_parts(path, false);
        self.alternatives
            .iter()
            .any(|alternative| alternative.matches(path, &parts))
    }
}

struct Cached {
    pattern: Vec<u16>,
    compiled: Compiled,
}

thread_local! {
    static CACHE: RefCell<Option<Cached>> = const { RefCell::new(None) };
}

fn matches_glob(mut path: Vec<u16>, mut pattern: Vec<u16>, windows: bool) -> bool {
    // Node uses windowsPathsNoEscape even for the POSIX variant.
    separators(&mut pattern);
    if windows {
        separators(&mut path);
    }

    if pattern.len() > MAX_CACHED_UNITS {
        return Compiled::new(pattern).matches(&path);
    }

    CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(entry) = cache.as_ref()
            && entry.pattern == pattern
        {
            return entry.compiled.matches(&path);
        }
        let compiled = Compiled::new(pattern.clone());
        let result = compiled.matches(&path);
        if compiled.cacheable {
            *cache = Some(Cached { pattern, compiled });
        }
        result
    })
}

#[op]
pub fn path_match_glob(path: JsString<'_>, pattern: JsString<'_>, windows: bool) -> bool {
    matches_glob(path.to_utf16_units(), pattern.to_utf16_units(), windows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(path: &str, pattern: &str, windows: bool) -> bool {
        matches_glob(
            path.encode_utf16().collect(),
            pattern.encode_utf16().collect(),
            windows,
        )
    }

    #[test]
    fn glob_contract() {
        for (path, pattern, expected) in [
            ("/foo/bar.js", "/foo/*.js", true),
            ("/foo/a/bar.js", "/foo/*.js", false),
            ("a/b/c.js", "**/*.js", true),
            ("a/.hidden.js", "**/*.js", false),
            ("a/file.ts", "a/*.{js,ts}", true),
            ("a/b1.txt", "a/b[0-9].txt", true),
            ("a/bx.txt", "a/b[!0-9].txt", true),
            ("a/b1.txt", "a/b[!0-9].txt", false),
            ("", "*", false),
            ("", "./**", false),
            ("", "**", true),
            ("/a", "**", true),
            ("a", "a/**", false),
            ("a/", "a/**", true),
            ("a/./b", "a/b", true),
            ("a//b", "a/b", true),
            ("a/x/../b", "a/b", true),
            ("a/b", "a/*/b", false),
            ("a/b", "a/**/b", true),
            ("a/.b", "a/*", false),
            ("a/.b", "a/.*", true),
            ("x", "{x,{y,z}}", true),
            ("z", "{x,{y,z}}", true),
            ("a", "[", false),
            ("[", "[", true),
            ("😀", "??", true),
            ("😀", "?", false),
        ] {
            assert_eq!(
                matches(path, pattern, false),
                expected,
                "{path:?}, {pattern:?}"
            );
        }
        assert!(matches(r"C:\a\b.js", r"C:\**\*.js", true));
        assert!(!matches(r"C:\a\b.js", r"C:\**\*.js", false));
        // Do not turn different lone surrogates into the same replacement character.
        assert!(!matches_glob(vec![0xd800], vec![0xd801], false));
    }

    #[test]
    fn cache_reuses_pattern_without_retaining_paths() {
        assert!(matches("a.js", "*.js", false));
        assert!(!matches("a.ts", "*.js", false));
        assert!(matches("a.ts", "*.ts", false));
        assert!(!matches("a.js", "*.ts", false));
        assert!(!matches("a", &"{a,b}".repeat(12), false));
        let pattern = format!("{}{}", "a".repeat(128), "{b,c}".repeat(10));
        let compiled = Compiled::new(pattern.encode_utf16().collect());
        assert!(!compiled.cacheable);
    }
}
