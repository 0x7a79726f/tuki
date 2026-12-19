//! Experimental synchronous Node-API implementation. This is not a complete
//! implementation of any Node-API version.
//! The public Node-API C headers define the ABI; no upstream source is copied.

use std::{
    cell::{Cell, RefCell},
    ffi::{CStr, c_char, c_void},
    num::NonZeroUsize,
    path::Path,
    ptr,
    rc::Rc,
};

use super::{LocalHandles, allocate_id};
use tuki_core::values::{Array, Ctx, Error, Function, Object, Persistent, Promise, Result, Value};

mod extra;
use extra::*;
mod asynchronous;
use asynchronous::*;
mod threadsafe;
use threadsafe::*;
mod buffers;
use buffers::*;
mod objects;
use objects::*;
mod callbacks;
use callbacks::*;
mod lifecycle;
pub(crate) use lifecycle::initialize_lifecycle;
use lifecycle::*;
mod uv;
use uv::*;

type Handle = *mut c_void;
type Status = i32;
type Callback = unsafe extern "C" fn(Handle, Handle) -> Handle;
type Registration = unsafe extern "C" fn(Handle, Handle) -> Handle;

const OK: Status = 0;
const INVALID: Status = 1;
const OBJECT_EXPECTED: Status = 2;
const STRING_EXPECTED: Status = 3;
const FUNCTION_EXPECTED: Status = 5;
const NUMBER_EXPECTED: Status = 6;
const BOOLEAN_EXPECTED: Status = 7;
const ARRAY_EXPECTED: Status = 8;
const FAILURE: Status = 9;
const PENDING: Status = 10;
const SCOPE_MISMATCH: Status = 13;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct ErrorInfo {
    error_message: *const c_char,
    engine_reserved: *mut c_void,
    engine_error_code: u32,
    error_code: Status,
}

struct Environment {
    id: NonZeroUsize,
    handles: RefCell<LocalHandles>,
    pending: RefCell<Option<Error>>,
    last_error: Cell<ErrorInfo>,
    deferred: RefCell<std::collections::HashMap<NonZeroUsize, Persistent>>,
    references: RefCell<std::collections::HashMap<NonZeroUsize, Reference>>,
    lifecycle: Lifecycle,
    closing: Cell<bool>,
    uv_loop: Rc<UvLoop>,
    contexts: RefCell<std::collections::HashMap<NonZeroUsize, NativeAsyncContext>>,
    external_memory: Cell<i64>,
    works: RefCell<std::collections::HashMap<NonZeroUsize, Rc<AsyncWork>>>,
    threadsafe: RefCell<std::collections::HashMap<NonZeroUsize, Rc<ThreadsafeOwner>>>,
}

impl Environment {
    fn new(ctx: Ctx<'_>) -> Result<Rc<Self>> {
        Ok(Rc::new(Self {
            id: allocate_id().ok_or_else(|| Error::message("Node-API handle IDs exhausted"))?,
            handles: RefCell::default(),
            pending: RefCell::default(),
            last_error: Cell::new(ErrorInfo {
                error_message: ptr::null(),
                engine_reserved: ptr::null_mut(),
                engine_error_code: 0,
                error_code: OK,
            }),
            deferred: RefCell::default(),
            references: RefCell::default(),
            lifecycle: Lifecycle::default(),
            closing: Cell::new(false),
            uv_loop: runtime_uv_loop(ctx)?,
            contexts: RefCell::default(),
            external_memory: Cell::new(0),
            works: RefCell::default(),
            threadsafe: RefCell::default(),
        }))
    }

    fn handle(&self) -> Handle {
        ptr::without_provenance_mut(self.id.get())
    }

    fn save(&self, value: Value<'_>) -> std::result::Result<Handle, Status> {
        self.handles.borrow_mut().save(value).ok_or(FAILURE)
    }

    fn value<'js>(&self, ctx: Ctx<'js>, handle: Handle) -> std::result::Result<Value<'js>, Status> {
        let value = self
            .handles
            .borrow()
            .restore(ctx, handle)
            .map_err(|_| INVALID)?;
        value.ok_or(INVALID)
    }

    fn js<T>(&self, result: Result<T>) -> std::result::Result<T, Status> {
        result.map_err(|error| {
            *self.pending.borrow_mut() = Some(error);
            PENDING
        })
    }

    fn status(&self, status: Status) -> Status {
        self.last_error.set(ErrorInfo {
            error_message: match status {
                OK => ptr::null(),
                INVALID => c"Invalid argument".as_ptr(),
                PENDING => c"An exception is pending".as_ptr(),
                SCOPE_MISMATCH => c"Handle scope mismatch".as_ptr(),
                _ => c"Node-API operation failed".as_ptr(),
            },
            engine_reserved: ptr::null_mut(),
            engine_error_code: 0,
            error_code: status,
        });
        status
    }
}

#[derive(Clone)]
struct CallbackInfo {
    id: NonZeroUsize,
    this: Handle,
    new_target: Handle,
    args: Vec<Handle>,
    data: Handle,
}

struct Frame {
    env: Rc<Environment>,
    context: *const c_void,
    implicit_depth: usize,
    info: Option<CallbackInfo>,
    callback_scopes: Vec<(NonZeroUsize, tuki_core::ops::AsyncContextSnapshot)>,
}

thread_local! {
    static FRAMES: RefCell<Vec<Frame>> = const { RefCell::new(Vec::new()) };
}

struct EntryGuard {
    env: Rc<Environment>,
    original_depth: usize,
}

impl Drop for EntryGuard {
    fn drop(&mut self) {
        let frame = FRAMES
            .with(|frames| frames.borrow_mut().pop())
            .expect("native frame");
        // SAFETY: the entry frame's Ctx remains live until this guard drops.
        let ctx = unsafe { *frame.context.cast::<Ctx<'_>>() };
        for (_, previous) in frame.callback_scopes.into_iter().rev() {
            let _ = tuki_core::ops::replace_async_context(ctx, &previous);
        }
        self.env
            .handles
            .borrow_mut()
            .arena
            .unwind_to(self.original_depth);
    }
}

fn enter<T>(env: &Rc<Environment>, ctx: Ctx<'_>, f: impl FnOnce() -> Result<T>) -> Result<T> {
    env.uv_loop.update_time();
    let original_depth = {
        let mut handles = env.handles.borrow_mut();
        let depth = handles.arena.scopes.len();
        handles
            .open_scope()
            .ok_or_else(|| Error::message("Cannot open Node-API scope"))?;
        depth
    };
    FRAMES.with(|frames| {
        frames.borrow_mut().push(Frame {
            env: env.clone(),
            context: ptr::from_ref(&ctx).cast(),
            implicit_depth: original_depth + 1,
            info: None,
            callback_scopes: Vec::new(),
        })
    });
    let _guard = EntryGuard {
        env: env.clone(),
        original_depth,
    };
    let result = f();
    if let Some(error) = env.pending.borrow_mut().take() {
        return Err(error);
    }
    if FRAMES.with(|frames| !frames.borrow().last().unwrap().callback_scopes.is_empty()) {
        return Err(Error::message("Native addon left an open callback scope"));
    }
    if env.handles.borrow().arena.scopes.len() != original_depth + 1 {
        return Err(Error::message("Native addon left an open handle scope"));
    }
    result
}

// No foreign pointer is dereferenced to obtain the environment. The active frame
// proves owner-thread and lifetime; the RefCell borrow is released before running JS.
fn active(
    handle: Handle,
    allow_pending: bool,
    f: impl for<'js> FnOnce(&Environment, Ctx<'js>) -> std::result::Result<(), Status>,
) -> Status {
    let frame = FRAMES.with(|frames| {
        let frames = frames.borrow();
        let frame = frames.last()?;
        (frame.env.handle() == handle).then(|| (frame.env.clone(), frame.context))
    });
    let Some((env, context)) = frame else {
        return INVALID;
    };
    if !allow_pending && env.pending.borrow().is_some() {
        return env.status(PENDING);
    }
    // SAFETY: enter() keeps its Ctx on the owner thread's stack until the
    // frame is popped. The higher-ranked callback cannot return borrowed values.
    let ctx = unsafe { *context.cast::<Ctx<'_>>() };
    let status = match f(&env, ctx) {
        Ok(()) => OK,
        Err(status) => status,
    };
    env.status(status)
}

// SAFETY: the caller supplies a writable output pointer as specified by Node-API.
unsafe fn output<T>(out: *mut T, value: T) -> std::result::Result<(), Status> {
    if out.is_null() {
        return Err(INVALID);
    }
    unsafe {
        out.write(value);
    }
    Ok(())
}

unsafe fn text(ptr: *const c_char, len: usize) -> std::result::Result<String, Status> {
    if ptr.is_null() {
        return Err(INVALID);
    }
    let bytes = if len == usize::MAX {
        unsafe { CStr::from_ptr(ptr) }.to_bytes()
    } else {
        if len > isize::MAX as usize {
            return Err(INVALID);
        }
        unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), len) }
    };
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

fn fail_status(_: Status) -> Error {
    Error::message("Invalid native addon handle")
}

fn invoke<'js>(
    env: &Rc<Environment>,
    cb: Callback,
    data: Handle,
    args: &mut tuki_core::values::Arguments<'js>,
) -> Result<Value<'js>> {
    let ctx = args.ctx();
    enter(env, ctx, || {
        let this = env.save(args.this()).map_err(fail_status)?;
        let argv = (0..args.len())
            .map(|i| env.save(args.get(i)))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(fail_status)?;
        let id = allocate_id().ok_or_else(|| Error::message("Callback IDs exhausted"))?;
        FRAMES.with(|frames| {
            frames.borrow_mut().last_mut().unwrap().info = Some(CallbackInfo {
                id,
                this,
                new_target: ptr::null_mut(),
                args: argv,
                data,
            })
        });
        // SAFETY: the addon registered this C callback, and its library remains loaded.
        let result = unsafe { cb(env.handle(), ptr::without_provenance_mut(id.get())) };
        if result.is_null() {
            return Ok(ctx.undefined());
        }
        env.value(ctx, result).map_err(fail_status)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_undefined(env: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        unsafe { output(result, e.save(ctx.undefined())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_null(env: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        unsafe { output(result, e.save(ctx.null())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_global(env: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        unsafe { output(result, e.save(e.js(ctx.global())?.as_value())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_boolean(env: Handle, value: bool, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.boolean(value))?)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_double(
    env: Handle,
    value: f64,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.number(value))?)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_int32(env: Handle, value: i32, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.number(value as f64))?)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_uint32(
    env: Handle,
    value: u32,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.number(value as f64))?)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_int64(env: Handle, value: i64, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.number(value as f64))?)
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_double(
    env: Handle,
    value: Handle,
    result: *mut f64,
) -> Status {
    active(env, false, |e, ctx| {
        let n = e.value(ctx, value)?.as_number().ok_or(NUMBER_EXPECTED)?;
        unsafe { output(result, n) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_int32(
    env: Handle,
    value: Handle,
    result: *mut i32,
) -> Status {
    active(env, false, |e, ctx| {
        let n = e.value(ctx, value)?.as_number().ok_or(NUMBER_EXPECTED)?;
        unsafe { output(result, n.trunc().rem_euclid(4294967296.0) as u32 as i32) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_uint32(
    env: Handle,
    value: Handle,
    result: *mut u32,
) -> Status {
    active(env, false, |e, ctx| {
        let n = e.value(ctx, value)?.as_number().ok_or(NUMBER_EXPECTED)?;
        unsafe { output(result, n.trunc().rem_euclid(4294967296.0) as u32) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_int64(
    env: Handle,
    value: Handle,
    result: *mut i64,
) -> Status {
    active(env, false, |e, ctx| {
        let n = e.value(ctx, value)?.as_number().ok_or(NUMBER_EXPECTED)?;
        unsafe { output(result, if n.is_finite() { n as i64 } else { 0 }) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_bool(
    env: Handle,
    value: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let b = e.value(ctx, value)?.as_bool().ok_or(BOOLEAN_EXPECTED)?;
        unsafe { output(result, b) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_string_utf8(
    env: Handle,
    value: *const c_char,
    length: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let s = unsafe { text(value, length)? };
        unsafe { output(result, e.save(ctx.string(&s))?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_string_utf16(
    env: Handle,
    value: *const u16,
    length: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if value.is_null() {
            return Err(INVALID);
        }
        let mut len = length;
        if len == usize::MAX {
            len = 0;
            while unsafe { *value.add(len) } != 0 {
                len += 1;
            }
        }
        if len > isize::MAX as usize / 2 {
            return Err(INVALID);
        }
        let units = unsafe { std::slice::from_raw_parts(value, len) };
        unsafe { output(result, e.save(ctx.string_from_utf16(units))?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_string_utf8(
    env: Handle,
    value: Handle,
    buf: *mut c_char,
    size: usize,
    result: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let s = e.value(ctx, value)?.as_string().ok_or(STRING_EXPECTED)?;
        if buf.is_null() {
            return unsafe { output(result, s.len()) };
        }
        let mut len = s.len().min(size.saturating_sub(1));
        while !s.is_char_boundary(len) {
            len -= 1;
        }
        if size != 0 {
            unsafe {
                ptr::copy_nonoverlapping(s.as_ptr(), buf.cast::<u8>(), len);
                *buf.add(len) = 0;
            }
        }
        if !result.is_null() {
            unsafe {
                result.write(len);
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_typeof(env: Handle, value: Handle, result: *mut i32) -> Status {
    active(env, false, |e, ctx| {
        let v = e.value(ctx, value)?;
        let kind = if v.is_undefined() {
            0
        } else if v.is_null() {
            1
        } else if v.as_bool().is_some() {
            2
        } else if v.is_number() {
            3
        } else if v.is_string() {
            4
        } else if v.is_symbol() {
            5
        } else if v.is_function() {
            7
        } else if v.is_object() && e.js(is_external(ctx, &v))? {
            8
        } else if v.is_object() {
            6
        } else if v.is_bigint() {
            9
        } else {
            return Err(FAILURE);
        };
        unsafe { output(result, kind) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_object(env: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        let object = e.js(Object::new(ctx))?;
        unsafe { output(result, e.save(object.as_value())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_array(env: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        let array = e.js(Array::from_iter(ctx, std::iter::empty::<Value<'_>>()))?;
        unsafe { output(result, e.save(array.as_value())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_array_with_length(
    env: Handle,
    length: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if length > u32::MAX as usize {
            return Err(INVALID);
        }
        let array = e.js(Array::from_iter(ctx, std::iter::empty::<Value<'_>>()))?;
        e.js(array.set("length", ctx.number(length as f64)))?;
        unsafe { output(result, e.save(array.as_value())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_array(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| {
        let v = e.value(ctx, value)?;
        let is_array = e.js(v.is_array())?;
        unsafe { output(result, is_array) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_array_length(
    env: Handle,
    value: Handle,
    result: *mut u32,
) -> Status {
    active(env, false, |e, ctx| {
        let obj = e.value(ctx, value)?.as_object().ok_or(ARRAY_EXPECTED)?;
        if !e.js(obj.as_value().is_array())? {
            return Err(ARRAY_EXPECTED);
        }
        let length = e.js(Array::length(&obj))?;
        unsafe { output(result, length as u32) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_named_property(
    env: Handle,
    object: Handle,
    name: *const c_char,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let name = unsafe { text(name, usize::MAX)? };
        let value: Value = e.js(object.get(&name))?;
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_set_named_property(
    env: Handle,
    object: Handle,
    name: *const c_char,
    value: Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let name = unsafe { text(name, usize::MAX)? };
        e.js(object.set(&name, e.value(ctx, value)?))
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_has_named_property(
    env: Handle,
    object: Handle,
    name: *const c_char,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let name = unsafe { text(name, usize::MAX)? };
        unsafe { output(result, e.js(object.contains_key(&name))?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_element(
    env: Handle,
    object: Handle,
    index: u32,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let value: Value = e.js(object.get_index(index))?;
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_set_element(
    env: Handle,
    object: Handle,
    index: u32,
    value: Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        e.js(object.set(&index.to_string(), e.value(ctx, value)?))
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_open_handle_scope(env: Handle, result: *mut Handle) -> Status {
    active(env, true, |e, _ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let id = e.handles.borrow_mut().open_scope().ok_or(FAILURE)?;
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_close_handle_scope(env: Handle, scope: Handle) -> Status {
    active(env, true, |e, _ctx| {
        let id = NonZeroUsize::new(scope.addr()).ok_or(INVALID)?;
        let base = FRAMES.with(|f| f.borrow().last().unwrap().implicit_depth);
        let mut handles = e.handles.borrow_mut();
        if handles.arena.scopes.len() <= base
            || handles.arena.scopes.last().is_none_or(|s| s.2.is_some())
            || !handles.close_scope(id)
        {
            return Err(SCOPE_MISMATCH);
        }
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_function(
    env: Handle,
    name: *const c_char,
    length: usize,
    cb: Option<Callback>,
    data: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let cb = cb.ok_or(INVALID)?;
        let name = if name.is_null() {
            String::new()
        } else {
            unsafe { text(name, length)? }
        };
        let env = FRAMES.with(|f| f.borrow().last().unwrap().env.clone());
        let function = e.js(Function::new(ctx, &name, 0, move |args| {
            invoke(&env, cb, data, args)
        }))?;
        unsafe { output(result, e.save(function.as_value())?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_cb_info(
    env: Handle,
    info: Handle,
    argc: *mut usize,
    argv: *mut Handle,
    this: *mut Handle,
    data: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let info = FRAMES
            .with(|frames| frames.borrow().last()?.info.clone())
            .filter(|i| i.id.get() == info.addr())
            .ok_or(INVALID)?;
        if !argv.is_null() {
            if argc.is_null() {
                return Err(INVALID);
            }
            let capacity = unsafe { argc.read() };
            if capacity > isize::MAX as usize / std::mem::size_of::<Handle>() {
                return Err(INVALID);
            }
            for i in 0..capacity {
                let value = match info.args.get(i) {
                    Some(v) => *v,
                    None => e.save(ctx.undefined())?,
                };
                unsafe {
                    argv.add(i).write(value);
                }
            }
        }
        if !argc.is_null() {
            unsafe {
                argc.write(info.args.len());
            }
        }
        if !this.is_null() {
            unsafe {
                this.write(info.this);
            }
        }
        if !data.is_null() {
            unsafe {
                data.write(info.data);
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_call_function(
    env: Handle,
    recv: Handle,
    function: Handle,
    argc: usize,
    argv: *const Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let recv = e.value(ctx, recv)?;
        let f = e
            .value(ctx, function)?
            .as_function()
            .ok_or(FUNCTION_EXPECTED)?;
        if argc > isize::MAX as usize / std::mem::size_of::<Handle>()
            || (argc != 0 && argv.is_null())
        {
            return Err(INVALID);
        }
        let mut args = Vec::with_capacity(argc);
        for i in 0..argc {
            args.push(e.value(ctx, unsafe { argv.add(i).read() })?);
        }
        let value = e.js(f.call(recv, &args))?;
        if !result.is_null() {
            unsafe {
                output(result, e.save(value)?)?;
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_throw(env: Handle, error: Handle) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, error)?;
        *e.pending.borrow_mut() = Some(Error::throw(value));
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_throw_error(
    env: Handle,
    code: *const c_char,
    message: *const c_char,
) -> Status {
    active(env, false, |e, ctx| {
        let message = unsafe { text(message, usize::MAX)? };
        let value = Error::message(message).into_value(ctx);
        if !code.is_null() {
            let code = unsafe { text(code, usize::MAX)? };
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", ctx.string(&code)))?;
            }
        }
        *e.pending.borrow_mut() = Some(Error::throw(value));
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_throw_type_error(
    env: Handle,
    code: *const c_char,
    message: *const c_char,
) -> Status {
    active(env, false, |e, ctx| {
        let message = unsafe { text(message, usize::MAX)? };
        let value = Error::type_error(message).into_value(ctx);
        if !code.is_null() {
            let code = unsafe { text(code, usize::MAX)? };
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", ctx.string(&code)))?;
            }
        }
        *e.pending.borrow_mut() = Some(Error::throw(value));
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_throw_range_error(
    env: Handle,
    code: *const c_char,
    message: *const c_char,
) -> Status {
    active(env, false, |e, ctx| {
        let message = unsafe { text(message, usize::MAX)? };
        let value = Error::range_error(message).into_value(ctx);
        if !code.is_null() {
            let code = unsafe { text(code, usize::MAX)? };
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", ctx.string(&code)))?;
            }
        }
        *e.pending.borrow_mut() = Some(Error::throw(value));
        Ok(())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_exception_pending(env: Handle, result: *mut bool) -> Status {
    active(env, true, |e, _ctx| unsafe {
        output(result, e.pending.borrow().is_some())
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_and_clear_last_exception(
    env: Handle,
    result: *mut Handle,
) -> Status {
    active(env, true, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let error = e.pending.borrow_mut().take();
        let value = error
            .map(|error| error.into_value(ctx))
            .unwrap_or_else(|| ctx.undefined());
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_promise(
    env: Handle,
    deferred: *mut Handle,
    promise: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if deferred.is_null() || promise.is_null() {
            return Err(INVALID);
        }
        let value = e.js(Promise::new(ctx))?.as_value();
        let id = allocate_id().ok_or(FAILURE)?;
        let handle = e.save(value.clone())?;
        e.deferred.borrow_mut().insert(id, Persistent::save(value));
        unsafe {
            output(deferred, ptr::without_provenance_mut(id.get()))?;
            output(promise, handle)
        }
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_resolve_deferred(
    env: Handle,
    deferred: Handle,
    value: Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let id = NonZeroUsize::new(deferred.addr()).ok_or(INVALID)?;
        let value = e.value(ctx, value)?;
        let promise = e.deferred.borrow_mut().remove(&id).ok_or(INVALID)?;
        let promise = Promise::from_value(e.js(promise.value(ctx))?).ok_or(FAILURE)?;
        e.js(promise.resolve(value))
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_reject_deferred(
    env: Handle,
    deferred: Handle,
    value: Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let id = NonZeroUsize::new(deferred.addr()).ok_or(INVALID)?;
        let value = e.value(ctx, value)?;
        let promise = e.deferred.borrow_mut().remove(&id).ok_or(INVALID)?;
        let promise = Promise::from_value(e.js(promise.value(ctx))?).ok_or(FAILURE)?;
        e.js(promise.reject(value))
    })
}

// SAFETY: callers must obey the public Node-API C pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_promise(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, Promise::from_value(e.value(ctx, value)?).is_some())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_last_error_info(
    env: Handle,
    result: *mut *const ErrorInfo,
) -> Status {
    FRAMES.with(|frames| {
        let frames = frames.borrow();
        let Some(frame) = frames.last().filter(|frame| frame.env.handle() == env) else {
            return INVALID;
        };
        if result.is_null() {
            return INVALID;
        }
        unsafe {
            result.write(frame.env.last_error.as_ptr());
        }
        OK
    })
}

// Referencing every symbol prevents the static Rust archive from discarding
// them before the executable's dynamic export pass.
fn retain_symbols() {
    std::hint::black_box([
        napi_get_undefined as *const (),
        napi_get_null as *const (),
        napi_get_global as *const (),
        napi_get_boolean as *const (),
        napi_create_double as *const (),
        napi_create_int32 as *const (),
        napi_create_uint32 as *const (),
        napi_create_int64 as *const (),
        napi_get_value_double as *const (),
        napi_get_value_int32 as *const (),
        napi_get_value_uint32 as *const (),
        napi_get_value_int64 as *const (),
        napi_get_value_bool as *const (),
        napi_create_string_utf8 as *const (),
        napi_create_string_utf16 as *const (),
        napi_get_value_string_utf8 as *const (),
        napi_typeof as *const (),
        napi_create_object as *const (),
        napi_create_array as *const (),
        napi_create_array_with_length as *const (),
        napi_is_array as *const (),
        napi_get_array_length as *const (),
        napi_get_named_property as *const (),
        napi_set_named_property as *const (),
        napi_has_named_property as *const (),
        napi_get_element as *const (),
        napi_set_element as *const (),
        napi_open_handle_scope as *const (),
        napi_close_handle_scope as *const (),
        napi_create_function as *const (),
        napi_get_cb_info as *const (),
        napi_call_function as *const (),
        napi_throw as *const (),
        napi_throw_error as *const (),
        napi_throw_type_error as *const (),
        napi_throw_range_error as *const (),
        napi_is_exception_pending as *const (),
        napi_get_and_clear_last_exception as *const (),
        napi_create_promise as *const (),
        napi_resolve_deferred as *const (),
        napi_reject_deferred as *const (),
        napi_is_promise as *const (),
        napi_get_last_error_info as *const (),
        napi_async_init as *const (),
        napi_async_destroy as *const (),
        napi_make_callback as *const (),
        napi_open_callback_scope as *const (),
        napi_close_callback_scope as *const (),
        napi_adjust_external_memory as *const (),
        napi_get_uv_event_loop as *const (),
        uv_default_loop as *const (),
        uv_loop_get_data as *const (),
        uv_loop_set_data as *const (),
        uv_hrtime as *const (),
        uv_now as *const (),
        uv_update_time as *const (),
        uv_handle_size as *const (),
        uv_handle_get_data as *const (),
        uv_handle_set_data as *const (),
        uv_handle_get_type as *const (),
        uv_handle_get_loop as *const (),
        uv_handle_type_name as *const (),
        uv_is_active as *const (),
        uv_is_closing as *const (),
        uv_ref as *const (),
        uv_unref as *const (),
        uv_has_ref as *const (),
        uv_async_init as *const (),
        uv_async_send as *const (),
        uv_timer_init as *const (),
        uv_timer_start as *const (),
        uv_timer_stop as *const (),
        uv_timer_again as *const (),
        uv_timer_set_repeat as *const (),
        uv_timer_get_repeat as *const (),
        uv_timer_get_due_in as *const (),
        uv_close as *const (),
        napi_fatal_error as *const (),
        napi_fatal_exception as *const (),
        napi_define_class as *const (),
        napi_get_new_target as *const (),
        napi_new_instance as *const (),
        napi_instanceof as *const (),
        napi_create_symbol as *const (),
        napi_create_bigint_int64 as *const (),
        napi_create_bigint_uint64 as *const (),
        napi_create_bigint_words as *const (),
        napi_get_value_bigint_uint64 as *const (),
        napi_get_value_bigint_int64 as *const (),
        napi_get_value_bigint_words as *const (),
        napi_create_date as *const (),
        napi_is_date as *const (),
        napi_get_date_value as *const (),
        napi_run_script as *const (),
        napi_get_property_names as *const (),
        napi_get_all_property_names as *const (),
        napi_object_freeze as *const (),
        napi_object_seal as *const (),
        napi_create_arraybuffer as *const (),
        napi_is_arraybuffer as *const (),
        napi_get_arraybuffer_info as *const (),
        napi_detach_arraybuffer as *const (),
        napi_is_detached_arraybuffer as *const (),
        napi_create_typedarray as *const (),
        napi_is_typedarray as *const (),
        napi_get_typedarray_info as *const (),
        napi_create_dataview as *const (),
        napi_is_dataview as *const (),
        napi_get_dataview_info as *const (),
        napi_create_buffer as *const (),
        napi_create_buffer_copy as *const (),
        napi_is_buffer as *const (),
        napi_get_buffer_info as *const (),
        node_api_create_buffer_from_arraybuffer as *const (),
        napi_create_external_arraybuffer as *const (),
        napi_create_external_buffer as *const (),
        napi_create_threadsafe_function as *const (),
        napi_call_threadsafe_function as *const (),
        napi_acquire_threadsafe_function as *const (),
        napi_release_threadsafe_function as *const (),
        napi_get_threadsafe_function_context as *const (),
        napi_ref_threadsafe_function as *const (),
        napi_unref_threadsafe_function as *const (),
        napi_create_async_work as *const (),
        napi_queue_async_work as *const (),
        napi_cancel_async_work as *const (),
        napi_delete_async_work as *const (),
        napi_wrap as *const (),
        napi_unwrap as *const (),
        napi_remove_wrap as *const (),
        napi_add_finalizer as *const (),
        napi_create_external as *const (),
        napi_get_value_external as *const (),
        napi_type_tag_object as *const (),
        napi_check_object_type_tag as *const (),
        napi_add_env_cleanup_hook as *const (),
        napi_remove_env_cleanup_hook as *const (),
        napi_set_instance_data as *const (),
        napi_get_instance_data as *const (),
        napi_create_reference as *const (),
        napi_delete_reference as *const (),
        napi_reference_ref as *const (),
        napi_reference_unref as *const (),
        napi_get_reference_value as *const (),
        napi_open_escapable_handle_scope as *const (),
        napi_close_escapable_handle_scope as *const (),
        napi_escape_handle as *const (),
        napi_create_string_latin1 as *const (),
        napi_get_value_string_utf16 as *const (),
        napi_get_value_string_latin1 as *const (),
        napi_strict_equals as *const (),
        napi_coerce_to_bool as *const (),
        napi_coerce_to_number as *const (),
        napi_coerce_to_string as *const (),
        napi_coerce_to_object as *const (),
        napi_get_property as *const (),
        napi_get_prototype as *const (),
        napi_set_property as *const (),
        napi_has_property as *const (),
        napi_has_own_property as *const (),
        napi_delete_property as *const (),
        napi_has_element as *const (),
        napi_delete_element as *const (),
        napi_define_properties as *const (),
        napi_create_error as *const (),
        napi_create_type_error as *const (),
        napi_create_range_error as *const (),
        napi_is_error as *const (),
    ]);
}

pub(crate) fn load_addon<'js>(
    ctx: Ctx<'js>,
    path: &Path,
    exports: Value<'js>,
) -> Result<Value<'js>> {
    {
        retain_symbols();
        let path = path.canonicalize()?;
        // SAFETY: loading arbitrary native code is the explicit purpose of .node.
        #[cfg(unix)]
        let library = unsafe {
            use libloading::os::unix::{Library, RTLD_LOCAL, RTLD_NOW};
            Library::open(Some(&path), RTLD_NOW | RTLD_LOCAL)
        };
        #[cfg(windows)]
        let library = unsafe {
            use libloading::os::windows::{
                LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, Library,
            };
            Library::load_with_flags(
                &path,
                LOAD_LIBRARY_SEARCH_DEFAULT_DIRS | LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
            )
        };
        let library = library.map_err(|error| {
            Error::message(format!("{}: {error}", path.display())).with_code("ERR_DLOPEN_FAILED")
        })?;
        let register: Registration = unsafe {
            *library
                .get::<Registration>(b"napi_register_module_v1\0")
                .map_err(|error| {
                    Error::message(format!("{}: {error}", path.display()))
                        .with_code("ERR_DLOPEN_FAILED")
                })?
        };
        // Keep the library mapped for the process lifetime, including when registration
        // fails after publishing callbacks or native code retains global function pointers.
        std::mem::forget(library);
        let env = Environment::new(ctx)?;
        register_environment(ctx, env.clone())?;
        enter(&env, ctx, || {
            let handle = env.save(exports.clone()).map_err(fail_status)?;
            let result = unsafe { register(env.handle(), handle) };
            if result.is_null() {
                Ok(exports)
            } else {
                env.value(ctx, result).map_err(fail_status)
            }
        })
    }
}
