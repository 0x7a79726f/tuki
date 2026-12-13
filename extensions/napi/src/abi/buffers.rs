//! ArrayBuffer, typed array and Node Buffer C ABI.

use super::*;
use tuki_core::{
    ops,
    values::{ArrayBuffer, BufferView, TypedArrayKind},
};

type Finalize = unsafe extern "C" fn(Handle, Handle, Handle);
const ARRAYBUFFER_EXPECTED: Status = 19;
const NO_EXTERNAL_BUFFERS_ALLOWED: Status = 22;

const KINDS: [TypedArrayKind; 12] = [
    TypedArrayKind::Int8,
    TypedArrayKind::Uint8,
    TypedArrayKind::Uint8Clamped,
    TypedArrayKind::Int16,
    TypedArrayKind::Uint16,
    TypedArrayKind::Int32,
    TypedArrayKind::Uint32,
    TypedArrayKind::Float32,
    TypedArrayKind::Float64,
    TypedArrayKind::BigInt64,
    TypedArrayKind::BigUint64,
    TypedArrayKind::Float16,
];

unsafe fn optional<T>(out: *mut T, value: T) {
    if !out.is_null() {
        unsafe {
            out.write(value);
        }
    }
}

fn buffer_value<'js>(
    ctx: Ctx<'js>,
    buffer: &ArrayBuffer<'js>,
    offset: usize,
    length: usize,
) -> Result<Value<'js>> {
    let namespace = ops::builtin_namespace(ctx, "node:buffer")?;
    let constructor: Function = namespace.get("Buffer")?;
    constructor.call(
        ctx.undefined(),
        &[
            buffer.as_value(),
            ctx.number(offset as f64),
            ctx.number(length as f64),
        ],
    )
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_arraybuffer(
    env: Handle,
    len: usize,
    data: *mut Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let buffer = e.js(ArrayBuffer::zeroed(ctx, len))?;
        let pointer = e.js(buffer.data_pointer(0))?.cast();
        let handle = e.save(buffer.as_value())?;
        unsafe {
            optional(data, pointer);
            output(result, handle)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_arraybuffer(
    env: Handle,
    value: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            ArrayBuffer::from_value(e.value(ctx, value)?).is_some(),
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_arraybuffer_info(
    env: Handle,
    value: Handle,
    data: *mut Handle,
    length: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let buffer = ArrayBuffer::from_value(e.value(ctx, value)?).ok_or(ARRAYBUFFER_EXPECTED)?;
        if !data.is_null() {
            unsafe {
                output(data, e.js(buffer.data_pointer(0))?.cast())?;
            }
        }
        unsafe {
            optional(length, buffer.len());
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_detach_arraybuffer(env: Handle, value: Handle) -> Status {
    active(env, false, |e, ctx| {
        let buffer = ArrayBuffer::from_value(e.value(ctx, value)?).ok_or(ARRAYBUFFER_EXPECTED)?;
        e.js(buffer.detach())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_detached_arraybuffer(
    env: Handle,
    value: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            ArrayBuffer::from_value(e.value(ctx, value)?).is_some_and(|v| v.is_detached()),
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_typedarray(
    env: Handle,
    kind: i32,
    length: usize,
    buffer: Handle,
    offset: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let kind = *KINDS.get(kind as usize).ok_or(INVALID)?;
        let buffer = ArrayBuffer::from_value(e.value(ctx, buffer)?).ok_or(ARRAYBUFFER_EXPECTED)?;
        let view = e.js(buffer.typed_array(kind, length, offset))?;
        unsafe { output(result, e.save(view)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_typedarray(
    env: Handle,
    value: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            BufferView::from_value(e.value(ctx, value)?).is_some_and(|v| v.kind.is_some()),
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_typedarray_info(
    env: Handle,
    value: Handle,
    kind: *mut i32,
    length: *mut usize,
    data: *mut Handle,
    buffer: *mut Handle,
    offset: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let view = BufferView::from_value(e.value(ctx, value)?).ok_or(INVALID)?;
        let k = view.kind.ok_or(INVALID)?;
        if !data.is_null() {
            unsafe {
                output(data, e.js(view.buffer.data_pointer(view.offset))?.cast())?;
            }
        }
        if !buffer.is_null() {
            unsafe {
                output(buffer, e.save(view.buffer.as_value())?)?;
            }
        }
        unsafe {
            optional(
                kind,
                KINDS.iter().position(|&x| x == k).ok_or(FAILURE)? as i32,
            );
            optional(length, view.length);
            optional(offset, view.offset);
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_dataview(
    env: Handle,
    length: usize,
    buffer: Handle,
    offset: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let buffer = ArrayBuffer::from_value(e.value(ctx, buffer)?).ok_or(ARRAYBUFFER_EXPECTED)?;
        let view = e.js(buffer.data_view(length, offset))?;
        unsafe { output(result, e.save(view)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_dataview(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            BufferView::from_value(e.value(ctx, value)?).is_some_and(|v| v.kind.is_none()),
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_dataview_info(
    env: Handle,
    value: Handle,
    length: *mut usize,
    data: *mut Handle,
    buffer: *mut Handle,
    offset: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let view = BufferView::from_value(e.value(ctx, value)?)
            .filter(|v| v.kind.is_none())
            .ok_or(INVALID)?;
        if !data.is_null() {
            unsafe {
                output(data, e.js(view.buffer.data_pointer(view.offset))?.cast())?;
            }
        }
        if !buffer.is_null() {
            unsafe {
                output(buffer, e.save(view.buffer.as_value())?)?;
            }
        }
        unsafe {
            optional(length, view.byte_length);
            optional(offset, view.offset);
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_buffer(
    env: Handle,
    length: usize,
    data: *mut Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let buffer = e.js(ArrayBuffer::zeroed(ctx, length))?;
        let value = e.js(buffer_value(ctx, &buffer, 0, length))?;
        let pointer = e.js(buffer.data_pointer(0))?.cast();
        let handle = e.save(value)?;
        unsafe {
            optional(data, pointer);
            output(result, handle)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_buffer_copy(
    env: Handle,
    length: usize,
    data: *const c_void,
    result_data: *mut Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() || length > isize::MAX as usize || (length != 0 && data.is_null()) {
            return Err(INVALID);
        }
        let bytes = if length == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(data.cast::<u8>(), length) }
        };
        // Snapshot native memory before engine allocation can trigger GC.
        let bytes = bytes.to_vec();
        let buffer = e.js(ArrayBuffer::new(ctx, &bytes))?;
        let value = e.js(buffer_value(ctx, &buffer, 0, length))?;
        let pointer = e.js(buffer.data_pointer(0))?.cast();
        let handle = e.save(value)?;
        unsafe {
            optional(result_data, pointer);
            output(result, handle)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_buffer(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            BufferView::from_value(e.value(ctx, value)?).is_some(),
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_buffer_info(
    env: Handle,
    value: Handle,
    data: *mut Handle,
    length: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let view = BufferView::from_value(e.value(ctx, value)?)
            .filter(|v| v.kind.is_some())
            .ok_or(INVALID)?;
        if !data.is_null() {
            unsafe {
                output(data, e.js(view.buffer.data_pointer(view.offset))?.cast())?;
            }
        }
        unsafe {
            optional(length, view.byte_length);
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn node_api_create_buffer_from_arraybuffer(
    env: Handle,
    buffer: Handle,
    offset: usize,
    length: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let buffer = ArrayBuffer::from_value(e.value(ctx, buffer)?).ok_or(ARRAYBUFFER_EXPECTED)?;
        if buffer.is_detached()
            || offset
                .checked_add(length)
                .is_none_or(|end| end > buffer.len())
        {
            return Err(INVALID);
        }
        let value = e.js(buffer_value(ctx, &buffer, offset, length))?;
        unsafe { output(result, e.save(value)?) }
    })
}

// LibJS backing stores use registered primitive-storage cage allocations.
// Arbitrary malloc pointers cannot be adopted as zero-copy ArrayBuffers.
// Node-API explicitly allows runtimes to return this status so addons can
// fall back to a copied buffer. Never silently take ownership or copy here.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_external_arraybuffer(
    env: Handle,
    _data: Handle,
    _length: usize,
    _finalize: Option<Finalize>,
    _hint: Handle,
    _result: *mut Handle,
) -> Status {
    active(env, false, |_e, _ctx| Err(NO_EXTERNAL_BUFFERS_ALLOWED))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_external_buffer(
    env: Handle,
    _length: usize,
    _data: Handle,
    _finalize: Option<Finalize>,
    _hint: Handle,
    _result: *mut Handle,
) -> Status {
    active(env, false, |_e, _ctx| Err(NO_EXTERNAL_BUFFERS_ALLOWED))
}
