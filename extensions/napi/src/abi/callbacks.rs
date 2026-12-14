//! Native async contexts and callback scopes.

use super::*;
use tuki_core::ops;

#[derive(Clone)]
pub(super) struct NativeAsyncContext {
    snapshot: ops::AsyncContextSnapshot,
    _resource: Persistent,
    _name: Persistent,
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_async_init(
    env: Handle,
    resource: Handle,
    name: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let name = e.value(ctx, name)?;
        if !name.is_string() {
            return Err(STRING_EXPECTED);
        }
        let resource = if resource.is_null() {
            e.js(Object::new(ctx))?.as_value()
        } else {
            e.js(e.value(ctx, resource)?.to_object())?.as_value()
        };
        let snapshot = e.js(ops::capture_async_context(ctx))?;
        let id = allocate_id().ok_or(FAILURE)?;
        e.contexts.borrow_mut().insert(
            id,
            NativeAsyncContext {
                snapshot,
                _resource: Persistent::save(resource),
                _name: Persistent::save(name),
            },
        );
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_async_destroy(env: Handle, context: Handle) -> Status {
    active(env, true, |e, _| {
        let id = NonZeroUsize::new(context.addr()).ok_or(INVALID)?;
        e.contexts
            .borrow_mut()
            .remove(&id)
            .map(|_| ())
            .ok_or(INVALID)
    })
}

fn snapshot(
    e: &Environment,
    context: Handle,
) -> std::result::Result<Option<ops::AsyncContextSnapshot>, Status> {
    if context.is_null() {
        return Ok(None);
    }
    let id = NonZeroUsize::new(context.addr()).ok_or(INVALID)?;
    e.contexts
        .borrow()
        .get(&id)
        .map(|c| Some(c.snapshot.clone()))
        .ok_or(INVALID)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_make_callback(
    env: Handle,
    context: Handle,
    recv: Handle,
    function: Handle,
    argc: usize,
    argv: *const Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if argc > isize::MAX as usize / size_of::<Handle>() || (argc != 0 && argv.is_null()) {
            return Err(INVALID);
        }
        let snapshot = snapshot(e, context)?;
        let recv = e.value(ctx, recv)?;
        let function = e
            .value(ctx, function)?
            .as_function()
            .ok_or(FUNCTION_EXPECTED)?;
        let args = (0..argc)
            .map(|i| e.value(ctx, unsafe { *argv.add(i) }))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let value = if let Some(snapshot) = snapshot {
            e.js(ops::with_async_context(ctx, &snapshot, || {
                function.call(recv, &args)
            }))?
        } else {
            e.js(function.call(recv, &args))?
        };
        if !result.is_null() {
            unsafe {
                output(result, e.save(value)?)?;
            }
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_open_callback_scope(
    env: Handle,
    resource: Handle,
    context: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        if !resource.is_null() {
            e.value(ctx, resource)?;
        }
        let id = allocate_id().ok_or(FAILURE)?;
        let previous = if let Some(snapshot) = snapshot(e, context)? {
            e.js(ops::replace_async_context(ctx, &snapshot))?
        } else {
            e.js(ops::capture_async_context(ctx))?
        };
        FRAMES.with(|frames| {
            frames
                .borrow_mut()
                .last_mut()
                .unwrap()
                .callback_scopes
                .push((id, previous));
        });
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_close_callback_scope(env: Handle, scope: Handle) -> Status {
    active(env, true, |e, ctx| {
        let id = NonZeroUsize::new(scope.addr()).ok_or(INVALID)?;
        let previous = FRAMES
            .with(|frames| {
                let mut frames = frames.borrow_mut();
                let scopes = &mut frames.last_mut().unwrap().callback_scopes;
                if scopes.last().is_some_and(|(last, _)| *last == id) {
                    scopes.pop().map(|(_, snapshot)| snapshot)
                } else {
                    None
                }
            })
            .ok_or(14)?;
        e.js(ops::replace_async_context(ctx, &previous))?;
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_adjust_external_memory(
    env: Handle,
    change: i64,
    result: *mut i64,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let adjusted = e.external_memory.get().saturating_add(change).max(0);
        e.external_memory.set(adjusted);
        if change > 0 {
            ops::account_external_allocation(ctx, usize::try_from(change).unwrap_or(usize::MAX));
        }
        unsafe { output(result, adjusted) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_uv_event_loop(env: Handle, result: *mut Handle) -> Status {
    active(env, true, |_, _| {
        unsafe {
            output(result, ptr::null_mut())?;
        }
        // Tokio is not a uv_loop_t. Returning a fake pointer is unsafe.
        Err(FAILURE)
    })
}

/// Node triggers `uncaughtException` for the error. Tuki reports it on the next tick through
/// the same path as other uncaught exceptions, because native code cannot unwind the event
/// loop from inside this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_fatal_exception(env: Handle, error: Handle) -> Status {
    active(env, false, |e, ctx| {
        if error.is_null() {
            return Err(INVALID);
        }

        let error = e.value(ctx, error)?;

        e.js(super::asynchronous::queue_uncaught_exception(ctx, error))
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_fatal_error(
    location: *const c_char,
    location_len: usize,
    message: *const c_char,
    message_len: usize,
) -> ! {
    let location = unsafe { text(location, location_len) }.unwrap_or_default();
    let message = unsafe { text(message, message_len) }.unwrap_or_default();
    eprintln!("Fatal native addon error ({location}): {message}");
    std::process::abort()
}
