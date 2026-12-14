//! Filesystem path resolution shared by the module loader and filesystem APIs.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// Resolves the links in `path`, as Node does for module paths and `fs.realpathSync()`.
#[cfg(not(windows))]
pub fn real_path(path: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(path)
}

/// Resolves the links in `path`, as Node does for module paths and `fs.realpathSync()`.
///
/// Other components keep the caller's spelling. `canonicalize` alone would also expand
/// Windows 8.3 short names.
#[cfg(windows)]
pub fn real_path(path: &Path) -> io::Result<PathBuf> {
    use std::path::Component;

    let mut resolved = PathBuf::new();

    for component in std::path::absolute(path)?.components() {
        resolved.push(component);

        // A drive or share has no metadata until its root directory follows.
        if matches!(component, Component::Prefix(_)) {
            continue;
        }

        if fs::symlink_metadata(&resolved)?.is_symlink() {
            resolved = fs::canonicalize(&resolved)?;
        }
    }

    Ok(resolved)
}
