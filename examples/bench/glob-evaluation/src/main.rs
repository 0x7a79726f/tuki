mod previous_native;

use std::collections::BTreeMap;

// Variants follow corpus order: posix/cs, posix/nocase, win32/cs, win32/nocase.
const VARIANTS: [(bool, bool); 4] = [(false, false), (false, true), (true, false), (true, true)];

type Matcher = fn(&str, &str, bool, bool) -> bool;

fn normalize(path: &str, pattern: &str, windows: bool) -> (String, String) {
    // Node passes windowsPathsNoEscape, so backslashes are separators in patterns,
    // and in paths only for win32.
    let pattern = pattern.replace('\\', "/");
    let path = if windows {
        path.replace('\\', "/")
    } else {
        path.to_owned()
    };
    (path, pattern)
}

fn globset(path: &str, pattern: &str, windows: bool, nocase: bool) -> bool {
    let (path, pattern) = normalize(path, pattern, windows);
    globset::GlobBuilder::new(&pattern)
        .literal_separator(true)
        .case_insensitive(nocase)
        .backslash_escape(false)
        .empty_alternates(true)
        .build()
        .map(|glob| glob.compile_matcher().is_match(&path))
        .unwrap_or(false)
}

fn fast_glob(path: &str, pattern: &str, windows: bool, _nocase: bool) -> bool {
    let (path, pattern) = normalize(path, pattern, windows);
    fast_glob::glob_match(pattern.as_bytes(), path.as_bytes())
}

fn glob_match(path: &str, pattern: &str, windows: bool, _nocase: bool) -> bool {
    let (path, pattern) = normalize(path, pattern, windows);
    glob_match::glob_match(&pattern, &path)
}

fn wax(path: &str, pattern: &str, windows: bool, nocase: bool) -> bool {
    use wax::Program;
    let (path, pattern) = normalize(path, pattern, windows);
    let pattern = if nocase {
        format!("(?i){pattern}")
    } else {
        pattern
    };
    wax::Glob::new(&pattern)
        .map(|glob| glob.is_match(path.as_str()))
        .unwrap_or(false)
}

fn glob_crate(path: &str, pattern: &str, windows: bool, nocase: bool) -> bool {
    let (path, pattern) = normalize(path, pattern, windows);
    let options = glob::MatchOptions {
        case_sensitive: !nocase,
        require_literal_separator: true,
        require_literal_leading_dot: true,
    };
    glob::Pattern::new(&pattern)
        .map(|glob| glob.matches_with(&path, options))
        .unwrap_or(false)
}

fn satch(path: &str, pattern: &str, windows: bool, _nocase: bool) -> bool {
    let (path, pattern) = normalize(path, pattern, windows);
    std::panic::catch_unwind(|| satch::is_match(&path, &pattern)).unwrap_or(false)
}

fn zlob(path: &str, pattern: &str, windows: bool, _nocase: bool) -> bool {
    use zlob::{ZlobFlags, ZlobPattern};
    let (path, pattern) = normalize(path, pattern, windows);
    let flags = ZlobFlags::BRACE
        | ZlobFlags::DOUBLESTAR_RECURSIVE
        | ZlobFlags::EXTGLOB
        | ZlobFlags::NOESCAPE;
    ZlobPattern::compile(&pattern, flags)
        .map(|glob| glob.matches(&path, flags))
        .unwrap_or(false)
}

fn tuki_current(path: &str, pattern: &str, windows: bool, nocase: bool) -> bool {
    // The current matcher picks nocase from the host; only score the variant it implements.
    let _ = nocase;
    previous_native::matches_glob(
        path.encode_utf16().collect(),
        pattern.encode_utf16().collect(),
        windows,
    )
}

fn categories(path: &str, pattern: &str, windows: bool) -> Vec<&'static str> {
    let mut result = vec!["all"];
    let bytes = pattern.as_bytes();
    let extglob = bytes
        .windows(2)
        .any(|w| b"+*?@!".contains(&w[0]) && w[1] == b'(');
    if extglob {
        result.push("extglob");
    }
    if pattern.contains('{') && pattern.contains('}') {
        result.push(if pattern.contains("..") && !pattern.contains("/..") {
            "brace-range"
        } else {
            "brace"
        });
    }
    if pattern.contains("**") {
        result.push("globstar");
    }
    if pattern.contains("[[:") {
        result.push("posix-class");
    }
    if path.split(['/', '\\']).any(|part| part.starts_with('.'))
        || pattern.contains("/.")
        || pattern.starts_with('.')
    {
        result.push("dot");
    }
    if windows {
        result.push("windows");
    }
    if !path.is_ascii() || !pattern.is_ascii() {
        result.push("unicode");
    }
    result
}

fn compatibility(corpus_path: &str) -> Result<(), Box<dyn std::error::Error>> {
    let corpus: Vec<(String, String, String)> =
        serde_json::from_str(&std::fs::read_to_string(corpus_path)?)?;
    let matchers: [(&str, Matcher, bool); 8] = [
        ("tuki-current", tuki_current, true),
        ("globset", globset, false),
        ("fast-glob", fast_glob, false),
        ("glob-match", glob_match, false),
        ("wax", wax, false),
        ("glob", glob_crate, false),
        ("satch", satch, false),
        ("zlob", zlob, false),
    ];
    let host_nocase = cfg!(any(windows, target_os = "macos"));
    std::panic::set_hook(Box::new(|_| {}));
    for (name, matcher, host_only) in matchers {
        let mut totals: BTreeMap<(&str, usize), (u32, u32)> = BTreeMap::new();
        let mut failures = Vec::new();
        for (path, pattern, expected) in &corpus {
            for (variant, &(windows, nocase)) in VARIANTS.iter().enumerate() {
                if host_only && nocase != host_nocase {
                    continue;
                }
                let want = expected.as_bytes()[variant] == b'1';
                let got = std::panic::catch_unwind(|| matcher(path, pattern, windows, nocase))
                    .unwrap_or(!want);
                for category in categories(path, pattern, windows) {
                    let entry = totals.entry((category, variant)).or_default();
                    entry.1 += 1;
                    if got == want {
                        entry.0 += 1;
                    }
                }
                if got != want && failures.len() < 8 && variant == 0 {
                    failures.push(format!("{path:?} {pattern:?} want {want}"));
                }
            }
        }
        println!("## {name}");
        let mut by_category: BTreeMap<&str, (u32, u32)> = BTreeMap::new();
        for ((category, _), (ok, total)) in &totals {
            let entry = by_category.entry(category).or_default();
            entry.0 += ok;
            entry.1 += total;
        }
        for (category, (ok, total)) in by_category {
            println!(
                "{category:12} {ok:6}/{total:6} {:6.2}%",
                100.0 * ok as f64 / total as f64
            );
        }
        for failure in failures {
            println!("  e.g. {failure}");
        }
    }
    Ok(())
}

mod timing;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().collect();
    match arguments.get(1).map(String::as_str) {
        Some("--bench") => timing::run(),
        Some(path) => compatibility(path)?,
        None => {
            eprintln!("Usage: globeval <corpus.json> | --bench");
            std::process::exit(2);
        }
    }
    Ok(())
}
