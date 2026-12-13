use std::{fmt::Display, future::Future};

use tuki_macros::generate_ops_module;

use crate::values::{Ctx, IntoJs, Promise, Result};

mod async_context;
mod dom_exception;
mod microtasks;
mod modules;
mod stack;
use async_context::{get_async_context, set_async_context};
use dom_exception::register_dom_exception;
use microtasks::enqueue_microtask;
use modules::{
    builtin_modules, commonjs_builtin, commonjs_identity, commonjs_load, commonjs_lookup_paths,
    commonjs_require_module, commonjs_resolve, is_builtin_module,
};
use stack::{capture_stack_frames, map_stack_frames, stack_frames};

generate_ops_module!(
    ops = [
        get_async_context,
        set_async_context,
        enqueue_microtask,
        commonjs_resolve,
        commonjs_load,
        commonjs_require_module,
        commonjs_builtin,
        commonjs_identity,
        commonjs_lookup_paths,
        builtin_modules,
        is_builtin_module,
        stack_frames,
        capture_stack_frames,
        map_stack_frames,
        register_dom_exception,
    ],
    name = CoreOps
);

/// Schedule an owned native future on the current runtime's host event loop. The
/// returned promise settles on the runtime's thread after the future completes.
pub fn spawn<'js, F, T, E>(ctx: Ctx<'js>, future: F) -> Result<Promise<'js>>
where
    F: Future<Output = std::result::Result<T, E>> + Send + 'static,
    T: Send + 'static + for<'a> IntoJs<'a>,
    E: Display + Send + 'static,
{
    crate::runtime::event_loop::EventLoop::spawn_op(ctx, future)
}

/// Schedule a native operation whose event-loop reference can be changed by its owner.
pub fn spawn_tracked<'js, F, T, E>(
    ctx: Ctx<'js>,
    future: F,
    referenced: bool,
) -> Result<(Promise<'js>, crate::scheduling::TaskId)>
where
    F: Future<Output = std::result::Result<T, E>> + Send + 'static,
    T: Send + 'static + for<'a> IntoJs<'a>,
    E: Display + Send + 'static,
{
    crate::runtime::event_loop::EventLoop::spawn_tracked_op(ctx, future, referenced)
}

/// Change only the reference status of a pending asynchronous operation.
pub fn set_referenced(ctx: Ctx<'_>, id: crate::scheduling::TaskId, referenced: bool) -> Result<()> {
    crate::runtime::event_loop::EventLoop::set_async_referenced(ctx, id, referenced)
}

/// Whether an extension was selected for this runtime, independent of what the
/// embedding binary was compiled with.
pub fn has_extension(ctx: Ctx<'_>, name: &str) -> Result<bool> {
    Ok(crate::runtime::host::resolution(ctx)?
        .registry
        .extensions
        .iter()
        .any(|extension| extension.name == name))
}

/// Load a native addon into an existing CommonJS exports object.
/// Experimental: the implementation does not yet cover a full Node-API version.
pub fn load_native_addon<'js>(
    ctx: Ctx<'js>,
    path: &std::path::Path,
    exports: crate::values::Value<'js>,
) -> Result<crate::values::Value<'js>> {
    crate::napi::load_addon(ctx, path, exports)
}
