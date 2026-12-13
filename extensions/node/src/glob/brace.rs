//! Brace expansion, ported from brace-expansion 5.x and balanced-match 4.x as bundled
//! with minimatch in Node.js v24.22.1 (`deps/minimatch`). Both are Copyright (c) Julian
//! Gruber and released under the MIT License. See THIRD_PARTY_NOTICES.md.
//!
//! Strings are UTF-16 code units widened to `u32`, so escaped characters can use values
//! outside the UTF-16 range. Upstream uses random marker strings for the same purpose.

use super::{GlobError, MAX_DEPTH};

const EXPANSION_MAX: usize = 100_000;
const EXPANSION_MAX_LENGTH: usize = 4_000_000;

const ESCAPED_SLASH: u32 = 0x11_0000;
const ESCAPED_OPEN: u32 = 0x11_0001;
const ESCAPED_CLOSE: u32 = 0x11_0002;
const ESCAPED_COMMA: u32 = 0x11_0003;
const ESCAPED_PERIOD: u32 = 0x11_0004;

const BACKSLASH: u32 = b'\\' as u32;
const OPEN: u32 = b'{' as u32;
const CLOSE: u32 = b'}' as u32;
const COMMA: u32 = b',' as u32;
const PERIOD: u32 = b'.' as u32;
const DOLLAR: u32 = b'$' as u32;
const MINUS: u32 = b'-' as u32;
const ZERO: u32 = b'0' as u32;

type Text = Vec<u32>;

/// Expands `pattern` like `minimatch.braceExpand()` with the default limits.
pub fn brace_expand(pattern: &[u16]) -> Result<Vec<Vec<u16>>, GlobError> {
    if !has_brace_group(pattern) {
        return Ok(vec![pattern.to_vec()]);
    }

    let mut text: Text = Vec::with_capacity(pattern.len() + 2);
    // A leading "{}" is literal.
    if pattern.starts_with(&[OPEN as u16, CLOSE as u16]) {
        text.extend([BACKSLASH, OPEN, BACKSLASH, CLOSE]);
        text.extend(pattern[2..].iter().map(|&unit| u32::from(unit)));
    } else {
        text.extend(pattern.iter().map(|&unit| u32::from(unit)));
    }

    let expanded = Expander { depth: 0 }.expand(&escape_braces(&text), true)?;
    Ok(expanded.iter().map(|text| unescape_braces(text)).collect())
}

/// Tests `/\{(?:(?!\{).)*\}/`: an opening brace followed by a closing brace with no
/// other opening brace or line terminator between them.
fn has_brace_group(pattern: &[u16]) -> bool {
    let mut open = false;
    for &unit in pattern {
        match unit {
            0x7b => open = true,
            0x7d if open => return true,
            unit if is_line_terminator(u32::from(unit)) => open = false,
            _ => {}
        }
    }
    false
}

pub(super) fn is_line_terminator(unit: u32) -> bool {
    matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029)
}

fn escape_braces(text: &[u32]) -> Text {
    // Upstream runs one replacement per escape, in this order.
    let mut text = replace_escape(text, BACKSLASH, ESCAPED_SLASH);
    for (unit, marker) in [
        (OPEN, ESCAPED_OPEN),
        (CLOSE, ESCAPED_CLOSE),
        (COMMA, ESCAPED_COMMA),
        (PERIOD, ESCAPED_PERIOD),
    ] {
        text = replace_escape(&text, unit, marker);
    }
    text
}

fn replace_escape(text: &[u32], unit: u32, marker: u32) -> Text {
    let mut output = Vec::with_capacity(text.len());
    let mut index = 0;
    while index < text.len() {
        if text[index] == BACKSLASH && text.get(index + 1) == Some(&unit) {
            output.push(marker);
            index += 2;
        } else {
            output.push(text[index]);
            index += 1;
        }
    }
    output
}

fn unescape_braces(text: &[u32]) -> Vec<u16> {
    text.iter()
        .map(|&unit| match unit {
            ESCAPED_SLASH => BACKSLASH as u16,
            ESCAPED_OPEN => OPEN as u16,
            ESCAPED_CLOSE => CLOSE as u16,
            ESCAPED_COMMA => COMMA as u16,
            ESCAPED_PERIOD => PERIOD as u16,
            unit => unit as u16,
        })
        .collect()
}

/// `String.prototype.indexOf` for one unit, with a possibly negative start.
fn index_of(text: &[u32], unit: u32, from: isize) -> isize {
    let from = from.max(0) as usize;
    text.get(from..)
        .and_then(|rest| rest.iter().position(|&value| value == unit))
        .map_or(-1, |position| (from + position) as isize)
}

/// balanced-match's `range("{", "}", text)`.
fn balanced_range(text: &[u32]) -> Option<(usize, usize)> {
    let mut open = index_of(text, OPEN, 0);
    let mut close = index_of(text, CLOSE, open + 1);
    let mut index = open;
    let mut result = None;

    if open >= 0 && close > 0 {
        let mut starts: Vec<isize> = Vec::new();
        let mut left = text.len() as isize;
        let mut right = None;

        while index >= 0 && result.is_none() {
            if index == open {
                starts.push(index);
                open = index_of(text, OPEN, index + 1);
            } else if starts.len() == 1 {
                if let Some(start) = starts.pop() {
                    result = Some((start, close));
                }
            } else {
                if let Some(start) = starts.pop()
                    && start < left
                {
                    left = start;
                    right = Some(close);
                }
                close = index_of(text, CLOSE, index + 1);
            }
            index = if open < close && open >= 0 {
                open
            } else {
                close
            };
        }

        if !starts.is_empty()
            && let Some(right) = right
        {
            result = Some((left, right));
        }
    }

    result.map(|(start, end)| (start as usize, end as usize))
}

struct Balanced<'a> {
    pre: &'a [u32],
    body: &'a [u32],
    post: &'a [u32],
}

fn balanced(text: &[u32]) -> Option<Balanced<'_>> {
    let (start, end) = balanced_range(text)?;
    Some(Balanced {
        pre: &text[..start],
        body: &text[start + 1..end],
        post: &text[end + 1..],
    })
}

fn concat(parts: &[&[u32]]) -> Text {
    let mut output = Vec::with_capacity(parts.iter().map(|part| part.len()).sum());
    for part in parts {
        output.extend_from_slice(part);
    }
    output
}

fn split(text: &[u32], separator: u32) -> Vec<Text> {
    text.split(|&unit| unit == separator)
        .map(<[u32]>::to_vec)
        .collect()
}

fn is_digit(unit: u32) -> bool {
    (ZERO..=ZERO + 9).contains(&unit)
}

fn is_ascii_letter(unit: u32) -> bool {
    (u32::from(b'a')..=u32::from(b'z')).contains(&unit)
        || (u32::from(b'A')..=u32::from(b'Z')).contains(&unit)
}

/// Matches `-?\d+` at `index` and returns the end of the match.
fn signed_digits(text: &[u32], index: usize) -> Option<usize> {
    let start = if text.get(index) == Some(&MINUS) {
        index + 1
    } else {
        index
    };
    let length = text[start.min(text.len())..]
        .iter()
        .take_while(|&&unit| is_digit(unit))
        .count();
    (length > 0).then_some(start + length)
}

fn starts_with_range_separator(text: &[u32], index: usize) -> bool {
    text.get(index..index + 2) == Some(&[PERIOD, PERIOD])
}

/// `/^-?\d+\.\.-?\d+(?:\.\.-?\d+)?$/`
fn is_numeric_sequence(body: &[u32]) -> bool {
    let Some(end) = signed_digits(body, 0) else {
        return false;
    };
    if !starts_with_range_separator(body, end) {
        return false;
    }
    let Some(end) = signed_digits(body, end + 2) else {
        return false;
    };
    optional_step(body, end)
}

/// `/^[a-zA-Z]\.\.[a-zA-Z](?:\.\.-?\d+)?$/`
fn is_alpha_sequence(body: &[u32]) -> bool {
    body.len() >= 4
        && is_ascii_letter(body[0])
        && starts_with_range_separator(body, 1)
        && is_ascii_letter(body[3])
        && optional_step(body, 4)
}

fn optional_step(body: &[u32], index: usize) -> bool {
    if index == body.len() {
        return true;
    }
    starts_with_range_separator(body, index) && signed_digits(body, index + 2) == Some(body.len())
}

/// `/,(?!,).*\}/`
fn has_comma_before_close(text: &[u32]) -> bool {
    for (index, &unit) in text.iter().enumerate() {
        if unit != COMMA || text.get(index + 1) == Some(&COMMA) {
            continue;
        }
        for &next in &text[index + 1..] {
            if next == CLOSE {
                return true;
            }
            if is_line_terminator(next) {
                break;
            }
        }
    }
    false
}

/// The `numeric()` helper: integers parse as numbers, anything else is a character code.
fn numeric(text: &[u32]) -> f64 {
    let digits = signed_digits(text, 0) == Some(text.len());
    if digits {
        let text: String = text
            .iter()
            .filter_map(|&unit| char::from_u32(unit))
            .collect();
        if let Ok(value) = text.parse::<f64>() {
            return value;
        }
    }
    text.first().map_or(f64::NAN, |&unit| f64::from(unit))
}

/// `/^-?0\d/`
fn is_padded(text: &[u32]) -> bool {
    let start = usize::from(text.first() == Some(&MINUS));
    text.get(start) == Some(&ZERO) && text.get(start + 1).is_some_and(|&unit| is_digit(unit))
}

/// `Number.prototype.toString()` for the integral values that sequences produce.
fn number_to_text(value: f64) -> Text {
    let text = if value == 0.0 {
        "0".to_owned()
    } else if value.abs() < 1e21 {
        format!("{value}")
    } else {
        let text = format!("{value:e}");
        match text.split_once('e') {
            Some((mantissa, exponent)) if !exponent.starts_with('-') => {
                format!("{mantissa}e+{exponent}")
            }
            _ => text,
        }
    };
    text.bytes().map(u32::from).collect()
}

struct Expander {
    depth: usize,
}

impl Expander {
    fn enter(&mut self) -> Result<(), GlobError> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(GlobError::StackOverflow);
        }
        Ok(())
    }

    fn combine(acc: &[Text], pre: &[u32], values: &[Text], drop_empties: bool) -> Vec<Text> {
        let mut output = Vec::new();
        let mut length = 0;
        for prefix in acc {
            for value in values {
                if output.len() >= EXPANSION_MAX {
                    return output;
                }
                let expansion = concat(&[prefix, pre, value]);
                if drop_empties && expansion.is_empty() {
                    continue;
                }
                if length + expansion.len() > EXPANSION_MAX_LENGTH {
                    return output;
                }
                length += expansion.len();
                output.push(expansion);
            }
        }
        output
    }

    fn expand_sequence(body: &[u32], alpha: bool) -> Vec<Text> {
        let parts = split_range(body);
        let (Some(first), Some(second)) = (parts.first(), parts.get(1)) else {
            return Vec::new();
        };
        let start = numeric(first);
        let end = numeric(second);
        let width = first.len().max(second.len());
        let mut increment = match parts.get(2) {
            Some(step) if parts.len() == 3 => numeric(step).abs().max(1.0),
            _ => 1.0,
        };
        let reverse = end < start;
        if reverse {
            increment = -increment;
        }
        let pad = parts.iter().any(|part| is_padded(part));

        let mut values = Vec::new();
        let mut length = 0;
        let mut value = start;
        while (if reverse { value >= end } else { value <= end }) && values.len() < EXPANSION_MAX {
            let text = if alpha {
                // String.fromCharCode() applies ToUint16, and a backslash is dropped.
                let unit = value as i64 as u16;
                if unit == BACKSLASH as u16 {
                    Vec::new()
                } else {
                    vec![u32::from(unit)]
                }
            } else {
                let mut text = number_to_text(value);
                if pad && width > text.len() {
                    let zeros = vec![ZERO; width - text.len()];
                    text = if value < 0.0 {
                        concat(&[&[MINUS], &zeros, &text[1..]])
                    } else {
                        concat(&[&zeros, &text])
                    };
                }
                text
            };
            if length + text.len() > EXPANSION_MAX_LENGTH {
                break;
            }
            length += text.len();
            values.push(text);
            value += increment;
        }
        values
    }

    fn parse_comma_parts(&mut self, text: &[u32]) -> Result<Vec<Text>, GlobError> {
        if text.is_empty() {
            return Ok(vec![Vec::new()]);
        }
        let Some(group) = balanced(text) else {
            return Ok(split(text, COMMA));
        };

        self.enter()?;
        let mut parts = split(group.pre, COMMA);
        if let Some(last) = parts.last_mut() {
            last.push(OPEN);
            last.extend_from_slice(group.body);
            last.push(CLOSE);
        }
        let mut post = self.parse_comma_parts(group.post)?;
        if !group.post.is_empty() {
            let first = post.remove(0);
            if let Some(last) = parts.last_mut() {
                last.extend(first);
            }
            parts.extend(post);
        }
        self.depth -= 1;
        Ok(parts)
    }

    fn expand(&mut self, text: &[u32], top: bool) -> Result<Vec<Text>, GlobError> {
        self.enter()?;
        let result = self.expand_inner(text.to_vec(), top);
        self.depth -= 1;
        result
    }

    fn expand_inner(&mut self, mut text: Text, mut top: bool) -> Result<Vec<Text>, GlobError> {
        let mut acc: Vec<Text> = vec![Vec::new()];
        let mut drop_empties = false;
        let mut first_group = true;

        loop {
            let Some(group) = balanced(&text) else {
                return Ok(Self::combine(&acc, &text, &[Vec::new()], drop_empties));
            };
            let pre = group.pre.to_vec();
            let body = group.body.to_vec();
            let post = group.post.to_vec();

            if pre.last() == Some(&DOLLAR) {
                let literal = concat(&[&pre, &[OPEN], &body, &[CLOSE]]);
                acc = Self::combine(
                    &acc,
                    &literal,
                    &[Vec::new()],
                    drop_empties && post.is_empty(),
                );
                first_group = false;
                if post.is_empty() {
                    break;
                }
                text = post;
                continue;
            }

            let numeric_sequence = is_numeric_sequence(&body);
            let alpha_sequence = is_alpha_sequence(&body);
            let sequence = numeric_sequence || alpha_sequence;
            let options = body.contains(&COMMA);

            if !sequence && !options {
                if has_comma_before_close(&post) {
                    text = concat(&[&pre, &[OPEN], &body, &[ESCAPED_CLOSE], &post]);
                    top = true;
                    continue;
                }
                let literal = concat(&[&pre, &[OPEN], &body, &[CLOSE], &post]);
                return Ok(Self::combine(&acc, &literal, &[Vec::new()], drop_empties));
            }

            if first_group {
                drop_empties = top && !sequence;
                first_group = false;
            }

            let values = if sequence {
                Self::expand_sequence(&body, alpha_sequence)
            } else {
                let mut parts = self.parse_comma_parts(&body)?;
                if parts.len() == 1 {
                    parts = self
                        .expand(&parts[0], false)?
                        .into_iter()
                        .map(|part| concat(&[&[OPEN], &part, &[CLOSE]]))
                        .collect();
                    if parts.len() == 1 {
                        let literal = concat(&[&pre, &parts[0]]);
                        acc = Self::combine(
                            &acc,
                            &literal,
                            &[Vec::new()],
                            drop_empties && post.is_empty(),
                        );
                        if post.is_empty() {
                            break;
                        }
                        text = post;
                        continue;
                    }
                }

                let drops_empties = drop_empties
                    && post.is_empty()
                    && pre.is_empty()
                    && acc.iter().all(|prefix| prefix.is_empty());
                let mut values = Vec::new();
                let mut length = 0;
                'parts: for part in &parts {
                    for value in self.expand(part, false)? {
                        if drops_empties && value.is_empty() {
                            continue;
                        }
                        if values.len() >= EXPANSION_MAX
                            || length + value.len() > EXPANSION_MAX_LENGTH
                        {
                            break 'parts;
                        }
                        length += value.len();
                        values.push(value);
                    }
                }
                values
            };

            acc = Self::combine(&acc, &pre, &values, drop_empties && post.is_empty());
            if post.is_empty() {
                break;
            }
            text = post;
        }
        Ok(acc)
    }
}

/// `body.split(/\.\./)`
fn split_range(body: &[u32]) -> Vec<Text> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index + 1 < body.len() {
        if starts_with_range_separator(body, index) {
            parts.push(body[start..index].to_vec());
            index += 2;
            start = index;
        } else {
            index += 1;
        }
    }
    parts.push(body[start..].to_vec());
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expand(pattern: &str) -> Vec<String> {
        let units: Vec<u16> = pattern.encode_utf16().collect();
        brace_expand(&units)
            .unwrap()
            .iter()
            .map(|value| String::from_utf16(value).unwrap())
            .collect()
    }

    #[test]
    fn upstream_expansions() {
        // Cases from minimatch's test/brace-expand.js.
        for (pattern, expected) in [
            (
                "a{b,c{d,e},{f,g}h}x{y,z}",
                &[
                    "abxy", "abxz", "acdxy", "acdxz", "acexy", "acexz", "afhxy", "afhxz", "aghxy",
                    "aghxz",
                ][..],
            ),
            ("a{1..5}b", &["a1b", "a2b", "a3b", "a4b", "a5b"]),
            ("a{b}c", &["a{b}c"]),
            (
                "a{00..05}b",
                &["a00b", "a01b", "a02b", "a03b", "a04b", "a05b"],
            ),
            ("z{a,b},c}d", &["za,c}d", "zb,c}d"]),
            ("z{a,b{,c}d", &["z{a,bd", "z{a,bcd"]),
            ("a{b{c{d,e}f}g}h", &["a{b{cdf}g}h", "a{b{cef}g}h"]),
            (
                "a{b{c{d,e}f{x,y{}g}h",
                &["a{b{cdfxh", "a{b{cdfy{}gh", "a{b{cefxh", "a{b{cefy{}gh"],
            ),
            ("{a,b}${c}${d}", &["a${c}${d}", "b${c}${d}"]),
            ("${a}${b}{c,d}", &["${a}${b}c", "${a}${b}d"]),
            ("{a..e..2}", &["a", "c", "e"]),
            ("{5..1..2}", &["5", "3", "1"]),
            ("{-01..2}", &["-01", "000", "001", "002"]),
            ("{}{a,b}", &["{}a", "{}b"]),
        ] {
            assert_eq!(expand(pattern), expected, "{pattern}");
        }
    }

    #[test]
    fn deep_nesting_reports_overflow() {
        let pattern = format!("{}a,b{}", "{".repeat(2000), "}".repeat(2000));
        let units: Vec<u16> = pattern.encode_utf16().collect();
        assert!(matches!(
            brace_expand(&units),
            Err(GlobError::StackOverflow)
        ));
    }
}
