//! Tuki build metadata.

/// The Tuki version.
pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The full Git commit hash that this build was compiled from, resolved at build time.
///
/// Returns `None` when the build had no repository metadata or `TUKI_COMMIT_HASH` was set
/// to an empty value. A hash does not mean that the working tree was clean.
pub const fn commit_hash() -> Option<&'static str> {
    let hash = env!("TUKI_BUILD_COMMIT_HASH");

    if hash.is_empty() { None } else { Some(hash) }
}
