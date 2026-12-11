//! Build-time Git commit detection.
//!
//! The repository files are read directly so that builds work without a `git` binary.
//! `git rev-parse` is used only for layouts this parser does not understand, such as
//! reftable repositories. Nothing here runs when the compiled program starts.

use std::{
    error::Error,
    fmt, fs,
    path::{Path, PathBuf},
    process::Command,
};

/// Overrides or disables commit detection. An empty value disables it.
pub const OVERRIDE_VARIABLE: &str = "TUKI_COMMIT_HASH";
/// The compile-time environment variable that receives the commit, or an empty string.
pub const OUTPUT_VARIABLE: &str = "TUKI_BUILD_COMMIT_HASH";

/// A commit and the repository files whose changes can move it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Detection {
    pub commit: Option<String>,
    pub watched: Vec<PathBuf>,
}

#[derive(PartialEq, Eq)]
pub struct InvalidOverride(String);

// Build scripts print returned errors with `Debug`, so it shows the explanation.
impl fmt::Debug for InvalidOverride {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, formatter)
    }
}

impl fmt::Display for InvalidOverride {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{OVERRIDE_VARIABLE} must be a full 40 or 64 character hexadecimal commit hash, \
             or empty to omit it; got {:?}",
            self.0
        )
    }
}

impl Error for InvalidOverride {}

/// Resolve the commit for the package being built and export it to the compiler as
/// `TUKI_BUILD_COMMIT_HASH`. A missing repository or `git` binary yields an empty value.
pub fn emit_commit_hash() -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-env-changed={OVERRIDE_VARIABLE}");

    let commit = match std::env::var_os(OVERRIDE_VARIABLE) {
        Some(value) => parse_override(&value.to_string_lossy())?,
        None => {
            let manifest = std::env::var_os("CARGO_MANIFEST_DIR").ok_or("CARGO_MANIFEST_DIR")?;
            let detection = detect(Path::new(&manifest));

            for path in &detection.watched {
                println!("cargo:rerun-if-changed={}", path.display());
            }

            detection.commit
        }
    };

    println!(
        "cargo:rustc-env={OUTPUT_VARIABLE}={}",
        commit.unwrap_or_default()
    );

    Ok(())
}

/// Validate an explicit commit. Empty values mean that no commit should be reported.
pub fn parse_override(value: &str) -> Result<Option<String>, InvalidOverride> {
    let value = value.trim();

    if value.is_empty() {
        return Ok(None);
    }

    normalize_hash(value)
        .map(Some)
        .ok_or_else(|| InvalidOverride(value.to_owned()))
}

/// Find the repository containing `start` and resolve its `HEAD`.
pub fn detect(start: &Path) -> Detection {
    let Some((marker, git_dir)) = find_git_dir(start) else {
        return Detection::default();
    };

    let mut detection = Detection::default();

    // A `.git` file points a linked worktree or submodule at its real directory.
    if marker.is_file() {
        detection.watched.push(marker);
    }

    let common_dir = fs::read_to_string(git_dir.join("commondir"))
        .map(|relative| git_dir.join(relative.trim()))
        .unwrap_or_else(|_| git_dir.clone());
    let head_path = git_dir.join("HEAD");

    detection.watched.push(head_path.clone());

    let head = fs::read_to_string(&head_path).unwrap_or_default();
    let head = head.trim();

    detection.commit = match head.strip_prefix("ref:") {
        Some(reference) => resolve_reference(
            reference.trim(),
            &git_dir,
            &common_dir,
            &mut detection.watched,
        ),
        None => normalize_hash(head),
    };

    if detection.commit.is_none() {
        let reftable = common_dir.join("reftable");

        if reftable.is_dir() {
            detection.watched.push(reftable);
        }

        detection.commit = rev_parse(start);
    }

    detection
}

fn find_git_dir(start: &Path) -> Option<(PathBuf, PathBuf)> {
    for directory in start.ancestors() {
        let marker = directory.join(".git");

        if marker.is_dir() {
            return Some((marker.clone(), marker));
        }

        if marker.is_file() {
            let contents = fs::read_to_string(&marker).ok()?;
            let target = contents.trim().strip_prefix("gitdir:")?.trim();

            return Some((marker, directory.join(target)));
        }
    }

    None
}

fn resolve_reference(
    reference: &str,
    git_dir: &Path,
    common_dir: &Path,
    watched: &mut Vec<PathBuf>,
) -> Option<String> {
    if !reference.starts_with("refs/") || reference.split('/').any(|part| part == "..") {
        return None;
    }

    // Per-worktree refs live in the worktree's directory. Branches live in the common one.
    let candidates = if git_dir == common_dir {
        vec![common_dir.join(reference)]
    } else {
        vec![git_dir.join(reference), common_dir.join(reference)]
    };

    for candidate in &candidates {
        if let Ok(contents) = fs::read_to_string(candidate) {
            watched.push(candidate.clone());

            return normalize_hash(contents.trim());
        }
    }

    // A packed ref becomes a loose file on the next commit. Watch its nearest existing
    // directory under `refs`, because Cargo treats a missing file as always changed and
    // scans directories recursively. The reflog also records every move of `HEAD`.
    let refs = common_dir.join("refs");

    if let Some(directory) = candidates.last().and_then(|candidate| {
        candidate
            .ancestors()
            .skip(1)
            .take_while(|path| path.starts_with(&refs))
            .find(|path| path.is_dir())
    }) {
        watched.push(directory.to_path_buf());
    }

    let reflog = git_dir.join("logs/HEAD");

    if reflog.is_file() {
        watched.push(reflog);
    }

    let packed_refs = common_dir.join("packed-refs");
    let packed = fs::read_to_string(&packed_refs).ok()?;

    watched.push(packed_refs);

    packed
        .lines()
        .filter(|line| !line.starts_with('#') && !line.starts_with('^'))
        .filter_map(|line| line.split_once(' '))
        .find(|(_, name)| name.trim() == reference)
        .and_then(|(hash, _)| normalize_hash(hash))
}

fn rev_parse(directory: &Path) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(directory)
        .args(["rev-parse", "--verify", "--quiet", "HEAD"])
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    normalize_hash(String::from_utf8_lossy(&output.stdout).trim())
}

/// Accept full SHA-1 and SHA-256 object names only, in lowercase.
fn normalize_hash(value: &str) -> Option<String> {
    let full_length = matches!(value.len(), 40 | 64);

    if full_length && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(value.to_ascii_lowercase())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = "0123456789abcdef0123456789abcdef01234567";
    const SECOND: &str = "89abcdef0123456789abcdef0123456789abcdef";

    struct Directory(PathBuf);

    impl Directory {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "tuki-git-{name}-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ));

            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();

            Self(path)
        }

        fn write(&self, relative: &str, contents: &str) {
            let path = self.0.join(relative);

            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }
    }

    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn overrides_accept_full_hashes_and_reject_other_values() {
        let upper = FIRST.to_ascii_uppercase();
        let sha256 = "a".repeat(64);

        assert_eq!(parse_override(FIRST), Ok(Some(FIRST.to_owned())));
        assert_eq!(parse_override(&upper), Ok(Some(FIRST.to_owned())));
        assert_eq!(parse_override(&sha256), Ok(Some(sha256.clone())));
        assert_eq!(parse_override(""), Ok(None));
        assert_eq!(parse_override("  "), Ok(None));

        for invalid in ["0123456", "main", &format!("{FIRST}0"), &"g".repeat(40)] {
            let error = parse_override(invalid).unwrap_err();

            assert!(error.to_string().contains(OVERRIDE_VARIABLE), "{error}");
        }
    }

    #[test]
    fn branches_resolve_through_loose_and_packed_refs() {
        let repository = Directory::new("branch");
        let nested = repository.0.join("crates/core");

        fs::create_dir_all(&nested).unwrap();
        repository.write(".git/HEAD", "ref: refs/heads/main\n");
        repository.write(
            ".git/packed-refs",
            &format!("# pack-refs with: peeled\n{SECOND} refs/heads/main\n^{FIRST}\n"),
        );

        let packed = detect(&nested);

        assert_eq!(packed.commit.as_deref(), Some(SECOND));
        assert!(packed.watched.contains(&repository.0.join(".git/HEAD")));
        assert!(
            packed
                .watched
                .contains(&repository.0.join(".git/packed-refs"))
        );
        assert!(!packed.watched.contains(&repository.0.join(".git")));

        repository.write(".git/refs/tags/v1", &format!("{FIRST}\n"));

        let with_refs = detect(&nested);

        assert!(with_refs.watched.contains(&repository.0.join(".git/refs")));

        // A new commit writes a loose ref, which takes precedence over packed-refs.
        repository.write(".git/refs/heads/main", &format!("{FIRST}\n"));

        let loose = detect(&nested);

        assert_eq!(loose.commit.as_deref(), Some(FIRST));
        assert!(
            loose
                .watched
                .contains(&repository.0.join(".git/refs/heads/main"))
        );
    }

    #[test]
    fn detached_heads_and_linked_worktrees_are_supported() {
        let repository = Directory::new("worktree");

        repository.write("main/.git/HEAD", &format!("{FIRST}\n"));
        assert_eq!(
            detect(&repository.0.join("main")).commit.as_deref(),
            Some(FIRST)
        );

        repository.write("main/.git/refs/heads/feature", &format!("{SECOND}\n"));
        repository.write(
            "main/.git/worktrees/feature/HEAD",
            "ref: refs/heads/feature\n",
        );
        repository.write("main/.git/worktrees/feature/commondir", "../..\n");
        repository.write("feature/.git", "gitdir: ../main/.git/worktrees/feature\n");

        let worktree = detect(&repository.0.join("feature"));

        assert_eq!(worktree.commit.as_deref(), Some(SECOND));
        assert!(
            worktree
                .watched
                .contains(&repository.0.join("feature/.git"))
        );
    }

    #[test]
    fn missing_or_unreadable_metadata_yields_no_commit() {
        let archive = Directory::new("archive");

        assert_eq!(detect(&archive.0).commit, None);

        let broken = Directory::new("broken");

        broken.write(".git/HEAD", "ref: refs/heads/unborn\n");

        // No ref exists yet, and `git rev-parse` also fails or is unavailable.
        assert_eq!(detect(&broken.0).commit, None);

        let traversal = Directory::new("traversal");

        traversal.write(".git/HEAD", "ref: refs/../../outside\n");
        assert_eq!(detect(&traversal.0).commit, None);
    }

    #[test]
    fn real_repositories_match_git_when_it_is_installed() {
        let repository = Directory::new("real");
        let git = |args: &[&str]| {
            Command::new("git")
                .arg("-C")
                .arg(&repository.0)
                // Signing and hooks from the user's configuration must not affect the test.
                .args(["-c", "commit.gpgsign=false", "-c", "core.hooksPath="])
                .args(args)
                .env("GIT_AUTHOR_NAME", "Tuki")
                .env("GIT_AUTHOR_EMAIL", "tuki@example.invalid")
                .env("GIT_COMMITTER_NAME", "Tuki")
                .env("GIT_COMMITTER_EMAIL", "tuki@example.invalid")
                .output()
        };

        // Machines without Git are covered by the tests above.
        let Ok(init) = git(&["init", "--quiet"]) else {
            return;
        };

        assert!(init.status.success());
        assert!(
            git(&["commit", "--quiet", "--allow-empty", "-m", "first"])
                .unwrap()
                .status
                .success()
        );

        let expected = git(&["rev-parse", "HEAD"]).unwrap().stdout;
        let expected = String::from_utf8(expected).unwrap();

        assert_eq!(
            detect(&repository.0).commit.as_deref(),
            Some(expected.trim())
        );

        assert!(
            git(&["commit", "--quiet", "--allow-empty", "-m", "second"])
                .unwrap()
                .status
                .success()
        );

        let moved = git(&["rev-parse", "HEAD"]).unwrap().stdout;
        let moved = String::from_utf8(moved).unwrap();

        assert_ne!(moved, expected);
        assert_eq!(detect(&repository.0).commit.as_deref(), Some(moved.trim()));
    }
}
