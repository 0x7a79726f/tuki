//! Verify that the runtime reports the same upstream revision as the linked native archives.

#[test]
fn native_archive_revision_matches_engine() {
    assert_eq!(tuki_core::engine::version(), libjs_sys::LADYBIRD_REVISION);
}
