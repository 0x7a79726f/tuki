//! Glob matching for `path.matchesGlob()` and `fs.glob()`, ported from the minimatch
//! release bundled with Node.js v24.22.1 (`deps/minimatch`). minimatch is Copyright (c)
//! Isaac Z. Schlueter and Contributors and released under the Blue Oak Model License
//! 1.0.0. See THIRD_PARTY_NOTICES.md.
//!
//! Only the options Node passes are supported: `windowsPathsNoEscape`, `nonegate`,
//! `nocomment`, `optimizationLevel: 2`, `platform`, `nocase` and `nocaseMagicOnly`.
//! Strings are UTF-16 code units, as in JavaScript. Segment regular expressions are
//! compiled with LibRegex, the engine behind LibJS's `RegExp`.

mod ast;
mod brace;
mod class;
mod matcher;
mod ops;

pub use matcher::{Matcher, Options};
pub(crate) use ops::{glob_compile, glob_match, glob_parts, glob_sets, glob_test, path_match_glob};

use tuki_core::values::Error;

type Units = Vec<u16>;

/// minimatch's `MAX_PATTERN_LENGTH`.
const MAX_PATTERN_LENGTH: usize = 64 * 1024;

/// Bound brace and extglob parsing to protect native thread stacks. Node can accept
/// deeper nesting before its JavaScript stack throws a RangeError.
const MAX_DEPTH: usize = 256;

#[derive(Debug)]
pub enum GlobError {
    PatternTooLong,
    StackOverflow,
    /// A segment's regular expression did not compile.
    Syntax(String),
    /// LibRegex stopped a match that backtracked too much.
    BacktrackLimit,
}

impl From<GlobError> for Error {
    fn from(error: GlobError) -> Self {
        match error {
            GlobError::PatternTooLong => Error::type_error("pattern is too long"),
            GlobError::StackOverflow => Error::range_error("Maximum call stack size exceeded"),
            GlobError::Syntax(message) => Error::syntax_error(message),
            // LibJS throws an InternalError with this message for RegExp matches.
            GlobError::BacktrackLimit => {
                Error::message("Regular expression backtrack limit exceeded")
            }
        }
    }
}

fn units(text: &str) -> Units {
    text.encode_utf16().collect()
}

fn starts_with_at(text: &[u16], prefix: &[u16], index: usize) -> bool {
    text.get(index..)
        .is_some_and(|rest| rest.starts_with(prefix))
}

/// Whether a code unit matches `\s` in a JavaScript regular expression.
fn is_regexp_whitespace(unit: u16) -> bool {
    matches!(
        unit,
        0x09..=0x0d
            | 0x20
            | 0xa0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

/// minimatch's `regExpEscape()` for one code unit: `/[-[\]{}()*+?.,\\^$|#\s]/`.
fn regexp_escape(unit: u16, output: &mut Units) {
    let special = "-[]{}()*+?.,\\^$|#"
        .encode_utf16()
        .any(|special| special == unit);

    if special || is_regexp_whitespace(unit) {
        output.push(u16::from(b'\\'));
    }

    output.push(unit);
}

fn is_line_terminator(unit: u16) -> bool {
    matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029)
}

/// minimatch's `unescape()` without `windowsPathsNoEscape`:
/// `s.replace(/((?!\\).|^)\[([^\/\\])\]/g, "$1$2").replace(/\\([^\/])/g, "$1")`.
fn unescape(text: &[u16]) -> Units {
    const SLASH: u16 = b'/' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    const OPEN: u16 = b'[' as u16;
    const CLOSE: u16 = b']' as u16;

    let is_class_unit =
        |unit: Option<&u16>| unit.is_some_and(|&unit| unit != SLASH && unit != BACKSLASH);
    let mut classes_removed = Units::with_capacity(text.len());
    let mut index = 0;

    while index < text.len() {
        let unit = text[index];
        let after_character = unit != BACKSLASH
            && !is_line_terminator(unit)
            && text.get(index + 1) == Some(&OPEN)
            && is_class_unit(text.get(index + 2))
            && text.get(index + 3) == Some(&CLOSE);

        if after_character {
            classes_removed.push(unit);
            classes_removed.push(text[index + 2]);
            index += 4;
            continue;
        }

        let at_start =
            index == 0 && unit == OPEN && is_class_unit(text.get(1)) && text.get(2) == Some(&CLOSE);

        if at_start {
            classes_removed.push(text[1]);
            index += 3;
            continue;
        }

        classes_removed.push(unit);
        index += 1;
    }

    let mut output = Units::with_capacity(classes_removed.len());
    let mut index = 0;

    while index < classes_removed.len() {
        let unit = classes_removed[index];

        match classes_removed.get(index + 1) {
            Some(&next) if unit == BACKSLASH && next != SLASH => {
                output.push(next);
                index += 2;
            }
            _ => {
                output.push(unit);
                index += 1;
            }
        }
    }

    output
}

/// Applies a Unicode case mapping like `String.prototype.toLowerCase()` and
/// `toUpperCase()`. Lone surrogates are kept unchanged.
fn map_case(text: &[u16], convert: fn(&str) -> String) -> Units {
    let mut output = Units::with_capacity(text.len());
    let mut run = String::new();

    for decoded in char::decode_utf16(text.iter().copied()) {
        match decoded {
            Ok(character) => run.push(character),
            Err(error) => {
                output.extend(convert(&run).encode_utf16());
                run.clear();
                output.push(error.unpaired_surrogate());
            }
        }
    }

    output.extend(convert(&run).encode_utf16());
    output
}

fn to_lower_case(text: &[u16]) -> Units {
    if text.iter().all(|&unit| unit < 0x80) {
        return text
            .iter()
            .map(|&unit| (unit as u8).to_ascii_lowercase().into())
            .collect();
    }

    map_case(text, str::to_lowercase)
}

fn to_upper_case(text: &[u16]) -> Units {
    if text.iter().all(|&unit| unit < 0x80) {
        return text
            .iter()
            .map(|&unit| (unit as u8).to_ascii_uppercase().into())
            .collect();
    }

    map_case(text, str::to_uppercase)
}

#[cfg(test)]
mod tests;
