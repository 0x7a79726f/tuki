//! Facts about the JavaScript engine linked into this build.
//!
//! Heap statistics are sampled from the owning VM's LibGC heap.

/// The name of the JavaScript engine.
pub const ENGINE_NAME: &str = "LibJS";

/// The Ladybird commit that provides LibJS in this build.
pub const fn version() -> &'static str {
    env!("TUKI_LIBJS_REVISION")
}

/// Allocated GC cell bytes and backing storage, sampled on the VM's thread.
/// External bytes are the allocations reported by LibGC's cell callbacks.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HeapStatistics {
    pub total: u64,
    pub used: u64,
    pub external: u64,
    pub array_buffers: u64,
}

unsafe extern "C" {
    fn tuki_heap_statistics(heap: *mut std::ffi::c_void, out: *mut HeapStatistics);
}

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
