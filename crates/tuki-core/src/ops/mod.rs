use std::{fmt::Display, future::Future};

use rquickjs::{Ctx, IntoJs, Promise};
use tuki_macros::generate_ops_module;

mod microtasks;
mod modules;
use microtasks::enqueue_microtask;
use modules::{
    builtin_modules, commonjs_builtin, commonjs_identity, commonjs_load, commonjs_lookup_paths,
    commonjs_require_module, commonjs_resolve, is_builtin_module,
};

generate_ops_module!(
    ops = [
        enqueue_microtask,
        commonjs_resolve,
        commonjs_load,
        commonjs_require_module,
        commonjs_builtin,
        commonjs_identity,
        commonjs_lookup_paths,
        builtin_modules,
        is_builtin_module,
    ],
    name = CoreOps
);

/// Schedule an owned native future on the current runtime's host event loop.
pub fn spawn<'js, F, T, E>(ctx: &Ctx<'js>, future: F) -> rquickjs::Result<Promise<'js>>
where
    F: Future<Output = Result<T, E>> + Send + 'static,
    T: Send + 'static + for<'a> IntoJs<'a>,
    E: Display + Send + 'static,
{
    crate::runtime::event_loop::EventLoop::spawn_op(ctx, future)
}
