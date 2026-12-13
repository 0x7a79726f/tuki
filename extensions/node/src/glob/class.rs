//! Bracket expressions such as `[a-z]` and `[[:alpha:]]`, ported from
//! `src/brace-expressions.ts` in minimatch as bundled with Node.js v24.22.1.

use super::{Units, is_line_terminator, regexp_escape, starts_with_at, units};

/// POSIX classes: the regular expression ranges, whether they need the `u` flag, and
/// whether they are negated sets.
const POSIX_CLASSES: [(&str, &str, bool, bool); 14] = [
    ("[:alnum:]", r"\p{L}\p{Nl}\p{Nd}", true, false),
    ("[:alpha:]", r"\p{L}\p{Nl}", true, false),
    ("[:ascii:]", r"\x00-\x7f", false, false),
    ("[:blank:]", r"\p{Zs}\t", true, false),
    ("[:cntrl:]", r"\p{Cc}", true, false),
    ("[:digit:]", r"\p{Nd}", true, false),
    ("[:graph:]", r"\p{Z}\p{C}", true, true),
    ("[:lower:]", r"\p{Ll}", true, false),
    ("[:print:]", r"\p{C}", true, false),
    ("[:punct:]", r"\p{P}", true, false),
    ("[:space:]", r"\p{Z}\t\r\n\v\f", true, false),
    ("[:upper:]", r"\p{Lu}", true, false),
    ("[:word:]", r"\p{L}\p{Nl}\p{Nd}\p{Pc}", true, false),
    ("[:xdigit:]", "A-Fa-f0-9", false, false),
];

const BACKSLASH: u16 = b'\\' as u16;

/// A parsed bracket expression.
pub(super) struct Class {
    pub source: Units,
    pub unicode: bool,
    /// Code units consumed from the glob. Zero means the bracket is literal.
    pub consumed: usize,
    pub magic: bool,
}

/// Escapes `[`, `]`, `\` and `-` inside a regular expression class.
fn brace_escape(unit: u16, output: &mut Units) {
    if matches!(unit, 0x5b | 0x5d | 0x5c | 0x2d) {
        output.push(BACKSLASH);
    }

    output.push(unit);
}

fn escaped(unit: u16) -> Units {
    let mut output = Units::new();

    brace_escape(unit, &mut output);
    output
}

/// A class that can never match: `$.`.
fn never(glob: &[u16], position: usize) -> Class {
    Class {
        source: units("$."),
        unicode: false,
        consumed: glob.len() - position,
        magic: true,
    }
}

/// Whether `range` matches `/^\\?.$/`: one code unit other than a line terminator,
/// optionally after a backslash.
fn is_single_character(range: &[u16]) -> bool {
    let last = match range {
        [unit] => *unit,
        [BACKSLASH, unit] => *unit,
        _ => return false,
    };

    !is_line_terminator(last)
}

/// Parses the bracket expression that starts at `position`, which must be `[`.
pub(super) fn parse_class(glob: &[u16], position: usize) -> Class {
    let mut ranges: Vec<Units> = Vec::new();
    let mut negated_sets: Vec<&'static str> = Vec::new();
    let mut index = position + 1;
    let mut saw_start = false;
    let mut unicode = false;
    let mut escaping = false;
    let mut negate = false;
    let mut end = position;
    let mut range_start: Option<u16> = None;

    'units: while index < glob.len() {
        let unit = glob[index];

        if (unit == u16::from(b'!') || unit == u16::from(b'^')) && index == position + 1 {
            negate = true;
            index += 1;
            continue;
        }

        if unit == u16::from(b']') && saw_start && !escaping {
            end = index + 1;
            break;
        }

        saw_start = true;

        if unit == BACKSLASH && !escaping {
            escaping = true;
            index += 1;
            continue;
        }

        if unit == u16::from(b'[') && !escaping {
            for (name, ranges_source, needs_unicode, negated) in POSIX_CLASSES {
                if starts_with_at(glob, &units(name), index) {
                    if range_start.is_some() {
                        return never(glob, position);
                    }

                    index += name.len();

                    if negated {
                        negated_sets.push(ranges_source);
                    } else {
                        ranges.push(units(ranges_source));
                    }

                    unicode = unicode || needs_unicode;
                    continue 'units;
                }
            }
        }

        escaping = false;

        if let Some(start) = range_start.take() {
            if unit > start {
                let mut range = escaped(start);

                range.push(u16::from(b'-'));
                brace_escape(unit, &mut range);
                ranges.push(range);
            } else if unit == start {
                ranges.push(escaped(unit));
            }

            index += 1;
            continue;
        }

        if starts_with_at(glob, &units("-]"), index + 1) {
            let mut range = escaped(unit);

            range.extend(escaped(u16::from(b'-')));
            ranges.push(range);
            index += 2;
            continue;
        }

        if starts_with_at(glob, &units("-"), index + 1) {
            range_start = Some(unit);
            index += 2;
            continue;
        }

        ranges.push(escaped(unit));
        index += 1;
    }

    if end < index {
        return Class {
            source: Units::new(),
            unicode: false,
            consumed: 0,
            magic: false,
        };
    }

    if ranges.is_empty() && negated_sets.is_empty() {
        return never(glob, position);
    }

    if negated_sets.is_empty() && ranges.len() == 1 && is_single_character(&ranges[0]) && !negate {
        let range = &ranges[0];
        let unit = range[range.len() - 1];
        let mut source = Units::new();

        regexp_escape(unit, &mut source);

        return Class {
            source,
            unicode: false,
            consumed: end - position,
            magic: false,
        };
    }

    let mut positive = units(if negate { "[^" } else { "[" });

    for range in &ranges {
        positive.extend_from_slice(range);
    }

    positive.push(u16::from(b']'));

    let mut negative = units(if negate { "[" } else { "[^" });

    for set in &negated_sets {
        negative.extend(units(set));
    }

    negative.push(u16::from(b']'));

    let source = if !ranges.is_empty() && !negated_sets.is_empty() {
        let mut combined = units("(");

        combined.extend(positive);
        combined.push(u16::from(b'|'));
        combined.extend(negative);
        combined.push(u16::from(b')'));
        combined
    } else if !ranges.is_empty() {
        positive
    } else {
        negative
    };

    Class {
        source,
        unicode,
        consumed: end - position,
        magic: true,
    }
}
