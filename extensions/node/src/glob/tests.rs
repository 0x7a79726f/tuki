use super::{GlobError, Matcher, Options, ast::segment_source};

fn options(windows: bool, nocase: bool) -> Options {
    Options {
        windows,
        nocase,
        nocase_magic_only: true,
    }
}

fn compile(pattern: &str, windows: bool) -> Result<Matcher, GlobError> {
    let pattern: Vec<u16> = pattern.encode_utf16().collect();

    Matcher::new(&pattern, options(windows, false))
}

fn matches_with(path: &str, pattern: &str, windows: bool, nocase: bool) -> bool {
    let pattern: Vec<u16> = pattern.encode_utf16().collect();
    let path: Vec<u16> = path.encode_utf16().collect();

    Matcher::new(&pattern, options(windows, nocase))
        .expect("compiles")
        .matches(&path)
        .expect("matches")
}

fn matches(path: &str, pattern: &str) -> bool {
    matches_with(path, pattern, false, false)
}

#[test]
fn segment_sources_follow_minimatch() {
    assert_eq!(segment_source("*.js"), r"(?!\.)[^/]*?\.js");
    assert_eq!(segment_source("a.b"), "literal:a.b");
    assert_eq!(segment_source("[x]"), "literal:x");
    assert_eq!(segment_source("+(a|b)"), r"(?:a|b)+");
    assert_eq!(segment_source("!(a)"), r"(?:(?!(?:a(?:$|\/)))(?!\.)[^/]*?)");
    assert_eq!(segment_source("@()"), "literal:@()");
}

#[test]
fn segment_sources_follow_minimatch_10_2() {
    // Consecutive stars collapse.
    assert_eq!(segment_source("a**b"), "a[^/]*?b");
    // Nested extglobs are flattened.
    assert_eq!(segment_source("+(+(a))"), "(?:a)+");
    assert_eq!(segment_source("*(*(*(a|c)))"), "(?:a|c)*");
    // Upstream's usurped negation keeps sharing its parts with the new `@()` node, so the
    // following text is still copied into them.
    assert_eq!(segment_source("!(!(a))b"), "(?:ab)b");
    assert_eq!(
        segment_source("@(!(@(?(+(a)))))"),
        r"(?:(?!(?:(?:a)*(?:$|\/)))(?!\.)[^/]*?)",
    );
}

#[test]
fn paths_match_like_node() {
    assert!(matches("foo/bar/baz", "foo/[bcr]ar/baz"));
    assert!(!matches("foo/bar/baz", "foo/[!bcr]ar/baz"));
    assert!(matches("foo/bar/baz/boo", "foo/**"));
    assert!(!matches(".git/config", "**/*"));
    assert!(matches("a3b", "a{1..5}b"));
    assert!(matches_with(
        "foo\\bar\\baz",
        "foo/[bcr]ar/baz",
        true,
        false
    ));
    assert!(matches_with("C:\\a\\b.js", "c:/**/*.js", true, true));
    assert!(matches_with("x.JS", "*.js", false, true));
    assert!(!matches_with("x.JS", "x.js", false, true));
    assert!(!matches("ab", "!(a)b"));
}

#[test]
fn extglobs_match_like_minimatch_10_2() {
    assert!(matches("abb", "!(!(a))b"));
    assert!(!matches("ab", "!(!(a))b"));
    assert!(!matches("by", "@(!(a|b))y"));
    assert!(matches("xy", "@(!(a|b))y"));
    assert!(matches("aaa", "+(+(+(+(a))))"));
    assert!(!matches("@(a)", "@(@(@(@(a))))"));
}

#[test]
fn globstars_match_like_minimatch_10_2() {
    assert!(matches("a/b/c", "a/**/b/**/c"));
    assert!(matches("a/x/b/y/c", "a/**/b/**/c"));
    assert!(!matches("a/b/b/.c", "a/**/b/**/.c"));
    assert!(!matches("a", "a/**"));
    assert!(matches("a/b/c/", "a/**/c"));

    let pattern = format!("{}/b/**", vec!["**/a"; 50].join("/"));
    let unmatched = format!("{}/a", vec!["a"; 100].join("/"));
    let matched = format!("{}/b/c/d/e/a/b", vec!["a"; 100].join("/"));

    assert!(!matches(&unmatched, &pattern));
    assert!(matches(&matched, &pattern));
}

#[test]
fn windows_drives_are_not_removed_by_parent_references() {
    assert!(matches_with("C:/../x", "x", false, false));
    assert!(!matches_with("C:/../x", "x", true, false));
    assert!(matches_with("C:/x/../y", "C:/y", true, false));
}

#[test]
fn nested_extglobs_do_not_backtrack_exponentially() {
    // From minimatch's test/nested-extglob.ts.
    for (pattern, length) in [
        ("*(+(*(a|b)|c)|d)", 15),
        ("*(*(*(*(*(*(a|f)|g)|h)|i)|j)|k)", 15),
        ("*(*(+(+(?(@(a|t)|u)|v)|w)|x)|y)", 15),
        ("*(a|i)", 101),
        ("+(a|*(b|c)|d)a", 15),
    ] {
        let path = format!("{}z", "a".repeat(length));

        assert!(!matches(&path, pattern), "{pattern}");
    }
}

#[test]
fn lone_surrogates_match_like_javascript() {
    assert!(matches("\u{e000}", "[\u{e000}-\u{f8ff}]"));

    let pattern: Vec<u16> = "[\u{0}-\u{0}]".encode_utf16().collect();
    let mut pattern = pattern;

    // `[\ud800-\udfff]` with literal lone surrogates.
    pattern[1] = 0xd800;
    pattern[3] = 0xdfff;

    let matcher = Matcher::new(&pattern, options(false, false)).expect("compiles");

    assert!(matcher.matches(&[0xd801]).expect("matches"));
    assert!(!matcher.matches(&[u16::from(b'a')]).expect("matches"));
}

#[test]
fn long_and_deep_patterns_fail_like_node() {
    let long = vec![u16::from(b'a'); 64 * 1024 + 1];

    assert!(matches!(
        Matcher::new(&long, options(false, false)),
        Err(GlobError::PatternTooLong)
    ));

    let deep_extglob = format!("{}a{}", "+(".repeat(2000), ")".repeat(2000));

    assert!(matches!(
        compile(&deep_extglob, false),
        Err(GlobError::StackOverflow)
    ));

    let deep_braces = format!("{}a,b{}", "{".repeat(2000), "}".repeat(2000));

    assert!(matches!(
        compile(&deep_braces, false),
        Err(GlobError::StackOverflow)
    ));
}

#[test]
fn nesting_below_the_limit_fits_a_small_stack() {
    let patterns = [
        format!("{}a,b{}", "{".repeat(200), "}".repeat(200)),
        format!("{}a{}", "+(".repeat(250), ")".repeat(250)),
        format!("{}a{}", "+(*(".repeat(125), "))".repeat(125)),
        format!("{}a{}", "@(x|".repeat(250), ")".repeat(250)),
        format!("{}a{}", "!(".repeat(250), ")".repeat(250)),
    ];

    // Debug builds use several times more stack per level than release builds.
    let stack_size = 2 * 1024 * 1024;
    let thread = std::thread::Builder::new()
        .stack_size(stack_size)
        .spawn(move || {
            for pattern in patterns {
                let matcher = compile(&pattern, false).expect("compiles");

                matcher.matches(&[u16::from(b'a')]).expect("matches");
            }
        });

    thread.expect("spawns").join().expect("does not overflow");
}
