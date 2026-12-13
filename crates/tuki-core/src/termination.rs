//! Requests from JavaScript to stop the current runtime execution.
//!
//! Core never exits the host process. An exit request interrupts the VM, cancels pending
//! host work, and returns `TukiError::Exit` from the execution call. LibJS interrupts are
//! permanent, so later executions on the same runtime fail with `TukiError::Terminated`.

use crate::{
    runtime::event_loop::EventLoop,
    values::{Ctx, Error, Result},
};

/// Stop the current execution with `code` and return the error to propagate.
/// The thrown error bypasses JavaScript `catch` and `finally` blocks.
pub fn request_exit(ctx: Ctx<'_>, code: i32) -> Error {
    EventLoop::request_exit(ctx, code)
}

/// Record the exit code reported for normal completion through `Tuki::exit_code`.
pub fn set_exit_code(ctx: Ctx<'_>, code: Option<i32>) -> Result<()> {
    EventLoop::set_exit_code(ctx, code)
}

/// Register a single VM-owned lifecycle callback. Core remains independent of
/// Node's event names at the extension API boundary; no host process is exited.
pub fn register_lifecycle_handler(
    ctx: Ctx<'_>,
    callback: crate::values::Function<'_>,
) -> Result<()> {
    ctx.ensure_same_vm(callback.ctx())?;
    let host = crate::runtime::host::HostState::get(ctx.vm())?;
    if host.lifecycle.get().is_some() {
        return Err(Error::message("Lifecycle handler already registered"));
    }
    host.lifecycle.set(Some(callback.raw()));
    Ok(())
}
