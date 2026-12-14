//! Tuki build metadata.

/// The Tuki version.
pub const fn version() -> &'static str {
    env!("TUKI_RELEASE_VERSION")
}

/// The full Git commit hash that this build was compiled from, resolved at build time.
///
/// Returns `None` when the build had no repository metadata or `TUKI_COMMIT_HASH` was set
/// to an empty value. A hash does not mean that the working tree was clean.
pub const fn commit_hash() -> Option<&'static str> {
    let hash = env!("TUKI_BUILD_COMMIT_HASH");

    if hash.is_empty() { None } else { Some(hash) }
}

/// Versions of packages resolved for the build. Optional extension dependencies
/// are exposed by the extension only when that extension is installed.
pub const fn dependency_versions() -> &'static [(&'static str, Option<&'static str>)] {
    &[
        ("ada", option_env!("TUKI_DEP_ADA")),
        ("icu4x", option_env!("TUKI_DEP_ICU4X")),
        ("oxc", option_env!("TUKI_DEP_OXC")),
        ("oxcResolver", option_env!("TUKI_DEP_OXC_RESOLVER")),
        ("tokio", option_env!("TUKI_DEP_TOKIO")),
        ("libregex", option_env!("TUKI_DEP_LIBREGEX")),
        ("libunicode", option_env!("TUKI_DEP_LIBUNICODE")),
        ("libtextcodec", option_env!("TUKI_DEP_LIBTEXTCODEC")),
        ("rustls", option_env!("TUKI_DEP_RUSTLS")),
        ("reqwest", option_env!("TUKI_DEP_REQWEST")),
        ("hyper", option_env!("TUKI_DEP_HYPER")),
        ("ring", option_env!("TUKI_DEP_RING")),
    ]
}

pub const fn typescript_enabled() -> bool {
    cfg!(feature = "typescript")
}
pub const fn debug_build() -> bool {
    cfg!(debug_assertions)
}
