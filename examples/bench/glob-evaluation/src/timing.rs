use std::{hint::black_box, time::Instant};

use serde_json::json;

use super::previous_native;

type MatchFn = fn(&str, &str) -> bool;
type Compiled = Box<dyn Fn(&str) -> bool>;

fn zlob_flags() -> zlob::ZlobFlags {
    use zlob::ZlobFlags;

    ZlobFlags::BRACE | ZlobFlags::DOUBLESTAR_RECURSIVE | ZlobFlags::EXTGLOB | ZlobFlags::NOESCAPE
}

fn compile(name: &str, pattern: &str) -> Option<Compiled> {
    let compiled: Compiled = match name {
        "globset" => {
            let matcher = globset::GlobBuilder::new(pattern)
                .literal_separator(true)
                .backslash_escape(false)
                .empty_alternates(true)
                .build()
                .ok()?
                .compile_matcher();

            Box::new(move |path| matcher.is_match(path))
        }
        "glob" => {
            let matcher = glob::Pattern::new(pattern).ok()?;
            let options = glob::MatchOptions {
                case_sensitive: true,
                require_literal_separator: true,
                require_literal_leading_dot: true,
            };

            Box::new(move |path| matcher.matches_with(path, options))
        }
        "wax" => {
            use wax::Program;

            let matcher = wax::Glob::new(pattern).ok()?.into_owned();

            Box::new(move |path| matcher.is_match(path))
        }
        "zlob" => {
            let matcher = zlob::ZlobPattern::compile(pattern, zlob_flags()).ok()?;

            Box::new(move |path| matcher.matches(path, zlob_flags()))
        }
        _ => {
            let pattern = pattern.to_owned();
            let function: MatchFn = match name {
                "fast-glob" => {
                    |path, pattern| fast_glob::glob_match(pattern.as_bytes(), path.as_bytes())
                }
                "glob-match" => |path, pattern| glob_match::glob_match(pattern, path),
                "satch" => satch::is_match,
                "previous-native" => |path, pattern| {
                    previous_native::matches_glob(
                        path.encode_utf16().collect(),
                        pattern.encode_utf16().collect(),
                        false,
                    )
                },
                _ => panic!("unknown benchmark candidate: {name}"),
            };

            Box::new(move |path| function(path, &pattern))
        }
    };

    Some(compiled)
}

fn match_unique(name: &str, path: &str, pattern: &str) -> bool {
    match name {
        "fast-glob" => fast_glob::glob_match(pattern.as_bytes(), path.as_bytes()),
        "glob-match" => glob_match::glob_match(pattern, path),
        "satch" => satch::is_match(path, pattern),
        "previous-native" => previous_native::matches_glob(
            path.encode_utf16().collect(),
            pattern.encode_utf16().collect(),
            false,
        ),
        "globset" => globset::GlobBuilder::new(pattern)
            .literal_separator(true)
            .backslash_escape(false)
            .empty_alternates(true)
            .build()
            .expect("fixture grammar was validated before timing")
            .compile_matcher()
            .is_match(path),
        "glob" => glob::Pattern::new(pattern)
            .expect("fixture grammar was validated before timing")
            .matches_with(
                path,
                glob::MatchOptions {
                    case_sensitive: true,
                    require_literal_separator: true,
                    require_literal_leading_dot: true,
                },
            ),
        "wax" => {
            use wax::Program;
            wax::Glob::new(pattern)
                .expect("fixture grammar was validated before timing")
                .is_match(path)
        }
        "zlob" => zlob::ZlobPattern::compile(pattern, zlob_flags())
            .expect("fixture grammar was validated before timing")
            .matches(path, zlob_flags()),
        _ => panic!("unknown benchmark candidate: {name}"),
    }
}

fn fixture(workload: &str, index: usize) -> (String, String) {
    match workload {
        "simple" => (
            format!("src/a/file{index}.js"),
            format!("src/*/file{index}.js"),
        ),
        "globstar" => (
            format!("src/a/b/file{index}.js"),
            format!("src/**/file{index}.js"),
        ),
        "unicode" => (
            format!("日本/語/café{index}.ts"),
            format!("日本/**/café{index}.ts"),
        ),
        "extglob" => (
            format!("src/a/one{index}.js"),
            format!("src/**/@(one{index}|two{index}).js"),
        ),
        _ => panic!("unknown benchmark workload: {workload}"),
    }
}

pub fn run() {
    let candidates = [
        "previous-native",
        "fast-glob",
        "globset",
        "glob-match",
        "satch",
        "zlob",
        "glob",
        "wax",
    ];
    let mut results = Vec::new();

    for workload in ["simple", "globstar", "unicode", "extglob"] {
        for unique in [false, true] {
            let iterations = 2000;
            let fixtures: Vec<_> = (0..iterations)
                .map(|index| fixture(workload, if unique { index } else { 0 }))
                .collect();

            // Rotate candidate order to avoid assigning one candidate every cold or hot run.
            for round in 0..7 {
                for offset in 0..candidates.len() {
                    let name = candidates[(round + offset) % candidates.len()];
                    let Some(compiled) = compile(name, &fixtures[0].1) else {
                        results.push(json!({
                            "candidate": name,
                            "workload": workload,
                            "unique": unique,
                            "round": round,
                            "unsupported": "pattern rejected by compiler",
                        }));
                        continue;
                    };

                    for _ in 0..100 {
                        black_box(compiled(black_box(&fixtures[0].0)));
                    }

                    let start = Instant::now();
                    let mut hits = 0;

                    for (path, pattern) in &fixtures {
                        let matched = if unique {
                            match_unique(name, black_box(path), black_box(pattern))
                        } else {
                            compiled(black_box(path))
                        };

                        hits += usize::from(matched);
                    }

                    results.push(json!({
                        "candidate": name,
                        "workload": workload,
                        "unique": unique,
                        "round": round,
                        "iterations": iterations,
                        "hits": hits,
                        "ns_per_call": start.elapsed().as_nanos() as f64 / iterations as f64,
                    }));
                }
            }
        }
    }

    println!(
        "{}",
        serde_json::to_string_pretty(&results).expect("serializes measurements")
    );
}
