//! Escape hatch for integrations that share LibJS's garbage-collected heap.
//!
//! Ordinary extensions must use the lifetime-bound values API. These operations
//! are for engine integrations that implement their own collector-visible cells.

use super::{Ctx, Error, Result, Value};
use libjs_sys::libjs_rust::api;

/// # Safety
/// Do not retain the VM beyond runtime shutdown. All engine access must occur
/// on the owning thread and follow LibJS's GC and reentrancy contracts.
pub unsafe fn vm<'js>(ctx: Ctx<'js>) -> &'js api::Vm {
    ctx.vm()
}

/// # Safety
/// The VM must belong to a live Tuki runtime on the current thread.
pub unsafe fn context(vm: &api::Vm) -> Result<Ctx<'_>> {
    Ctx::new(vm)
}

/// # Safety
/// Raw values must remain rooted wherever GC can run; do not use them in a
/// different VM or after their owning context has ended.
pub unsafe fn raw(value: &Value<'_>) -> api::Value {
    value.raw()
}

/// # Safety
/// The value must be live, from this VM, and valid to root.
pub unsafe fn wrap(ctx: Ctx<'_>, value: api::Value) -> Value<'_> {
    Value::from_raw(ctx, value)
}

/// # Safety
/// The thrown value must be live and from this VM.
pub unsafe fn exception(ctx: Ctx<'_>, thrown: api::Throw) -> Error {
    Error::from_throw(ctx, thrown)
}
