//! Facts about the JavaScript engine owned by a runtime.

use std::ffi::CStr;

use rquickjs::{Ctx, qjs};

/// The QuickJS-ng version linked into this build.
pub fn version() -> &'static str {
    // SAFETY: JS_GetVersion returns a pointer to a static, NUL-terminated string.
    let version = unsafe { CStr::from_ptr(qjs::JS_GetVersion()) };

    version.to_str().unwrap_or("unknown")
}

/// Allocation statistics from the QuickJS allocator. These describe the engine heap,
/// not the host process.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MemoryUsage {
    /// Bytes currently allocated by the engine allocator.
    pub allocated: u64,
    /// Bytes used by live engine objects, strings, shapes, and other structures.
    pub used: u64,
    /// Bytes held by ArrayBuffer and typed array backing stores.
    pub binary: u64,
}

/// Compute engine allocation statistics. The cost grows with the number of live objects.
pub fn memory_usage(ctx: &Ctx<'_>) -> MemoryUsage {
    let mut usage = std::mem::MaybeUninit::<qjs::JSMemoryUsage>::zeroed();

    // SAFETY: The runtime pointer comes from a live context on this thread, and
    // JS_ComputeMemoryUsage fully initializes the output structure.
    let usage = unsafe {
        let runtime = qjs::JS_GetRuntime(ctx.as_raw().as_ptr());

        qjs::JS_ComputeMemoryUsage(runtime, usage.as_mut_ptr());
        usage.assume_init()
    };
    let bytes = |value: i64| u64::try_from(value).unwrap_or(0);

    MemoryUsage {
        allocated: bytes(usage.malloc_size),
        used: bytes(usage.memory_used_size),
        binary: bytes(usage.binary_object_size),
    }
}
