//! Facts about the JavaScript engine linked into this build.
//!
//! Heap statistics are sampled from the owning VM's LibGC heap.

/// The name of the JavaScript engine.
pub const ENGINE_NAME: &str = "LibJS";

/// The Ladybird commit that provides LibJS in this build.
pub const fn version() -> &'static str {
    libjs_sys::LADYBIRD_REVISION
}

pub use libjs_sys::ffi::HeapStatistics;
use libjs_sys::ffi::tuki_heap_statistics;

impl crate::values::Ctx<'_> {
    /// Sample this VM's heap. This is a diagnostic walk, not a constant-time counter.
    pub fn heap_statistics(self) -> HeapStatistics {
        let mut statistics = HeapStatistics::default();
        // SAFETY: Ctx borrows the live VM on its owning thread. The native bridge
        // writes a repr(C) struct and does not retain either pointer.
        unsafe {
            tuki_heap_statistics(self.vm().heap().raw().cast(), &raw mut statistics);
        }
        statistics
    }
}
