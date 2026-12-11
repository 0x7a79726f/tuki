//! Facts about the JavaScript engine linked into this build.
//!
//! The pinned LibJS revision has no public heap statistics API, so Tuki does not report
//! engine heap sizes.

/// The name of the JavaScript engine.
pub const ENGINE_NAME: &str = "LibJS";

/// The Ladybird commit that provides LibJS in this build.
pub const fn version() -> &'static str {
    env!("TUKI_LIBJS_REVISION")
}
