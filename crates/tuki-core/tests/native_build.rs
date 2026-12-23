//! Verify that the runtime reports the same upstream revision as the linked native archives.

#[test]
fn native_archive_revision_matches_engine() {
    assert_eq!(tuki_core::engine::version(), libjs_sys::LADYBIRD_REVISION);
}

#[test]
fn native_bridge_matches_engine_source_snapshot() {
    // SAFETY: the bridge exposes immutable process-lifetime C strings.
    unsafe {
        let revision = std::ffi::CStr::from_ptr(libjs_sys::ffi::libjs_native_revision());
        let snapshot = std::ffi::CStr::from_ptr(libjs_sys::ffi::libjs_native_engine_snapshot());
        assert_eq!(revision.to_str().unwrap(), tuki_core::engine::version());
        assert_eq!(snapshot.to_str().unwrap(), libjs_sys::ENGINE_SNAPSHOT);
    }
}
