//! JSX pragma comments such as `/** @jsxImportSource preact */`.
//!
//! Oxc applies these pragmas while transforming, but the runtime must know beforehand
//! whether a file selects its own JSX runtime, so that it can skip project configuration.

use oxc::transformer::JsxRuntime;

/// The JSX runtime that the file's leading comments select, if any.
///
/// Like Oxc, only comments before the first token count. `@jsxRuntime` wins. Otherwise
/// `@jsxImportSource` selects the automatic runtime and `@jsx` the classic one.
/// `@jsxFrag` alone selects nothing.
pub fn jsx_pragma_runtime(source: &str) -> Option<JsxRuntime> {
    let mut runtime = None;
    let mut import_source = false;
    let mut factory = false;

    for comment in leading_comments(source) {
        for (keyword, value) in pragmas(comment) {
            match keyword {
                "jsxRuntime" => match value {
                    "classic" => runtime = Some(JsxRuntime::Classic),
                    "automatic" => runtime = Some(JsxRuntime::Automatic),
                    _ => {}
                },
                "jsxImportSource" => import_source = true,
                "jsx" => factory = true,
                _ => {}
            }
        }
    }

    runtime.or(if import_source {
        Some(JsxRuntime::Automatic)
    } else if factory {
        Some(JsxRuntime::Classic)
    } else {
        None
    })
}

/// The text of each comment before the first token, after an optional hashbang.
fn leading_comments(source: &str) -> Vec<&str> {
    let mut rest = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut comments = Vec::new();

    if rest.starts_with("#!") {
        rest = rest.find(['\n', '\r']).map_or("", |end| &rest[end..]);
    }

    loop {
        rest = rest.trim_start();

        if let Some(line) = rest.strip_prefix("//") {
            let end = line.find(['\n', '\r']).unwrap_or(line.len());

            comments.push(&line[..end]);
            rest = &line[end..];
        } else if let Some(block) = rest.strip_prefix("/*") {
            let Some(end) = block.find("*/") else {
                break;
            };

            comments.push(&block[..end]);
            rest = &block[end + 2..];
        } else {
            break;
        }
    }

    comments
}

/// `(keyword, value)` pairs such as `("jsxRuntime", "classic")`. An `@` counts only at
/// the start of the comment or after whitespace or `*`, as in Oxc.
fn pragmas(comment: &str) -> impl Iterator<Item = (&str, &str)> {
    let mut words = comment
        .split(|character: char| character.is_whitespace() || character == '*')
        .filter(|word| !word.is_empty());

    std::iter::from_fn(move || {
        loop {
            let word = words.next()?;

            if word.starts_with("@jsx") {
                return Some((&word[1..], words.next().unwrap_or_default()));
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_runtimes_from_leading_pragmas() {
        let cases = [
            (
                "/** @jsxImportSource preact */\n<a />",
                Some(JsxRuntime::Automatic),
            ),
            ("// @jsx h\n<a />", Some(JsxRuntime::Classic)),
            ("/* @jsxRuntime classic */ <a />", Some(JsxRuntime::Classic)),
            (
                "/**\n * @jsxImportSource preact\n * @jsxRuntime classic\n */",
                Some(JsxRuntime::Classic),
            ),
            (
                "#!/usr/bin/env tuki\n// @jsxRuntime automatic\n",
                Some(JsxRuntime::Automatic),
            ),
            ("/** @jsxFrag Fragment */ <a />", None),
            ("const a = 1;\n/** @jsx h */", None),
            ("/** `@jsx` is documented elsewhere */", None),
            ("/** @jsxRuntime unknown */", None),
        ];

        for (source, expected) in cases {
            assert_eq!(jsx_pragma_runtime(source), expected, "{source}");
        }
    }
}
