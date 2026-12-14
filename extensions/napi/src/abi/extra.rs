//! Additional synchronous Node-API functions.

use super::*;
use tuki_core::values::{Property, WeakPersistent};

pub(super) struct Reference {
    count: u32,
    weak: WeakPersistent,
    strong: Option<Persistent>,
}

impl Reference {
    pub(super) fn new(value: Value<'_>, count: u32) -> Option<Self> {
        let weak = WeakPersistent::save(&value)?;
        let strong = (count != 0).then(|| Persistent::save(value));
        Some(Self {
            count,
            weak,
            strong,
        })
    }
}

fn reference_id(handle: Handle) -> std::result::Result<NonZeroUsize, Status> {
    NonZeroUsize::new(handle.addr()).ok_or(INVALID)
}

fn native_function<'js>(
    ctx: Ctx<'js>,
    name: &str,
    cb: Callback,
    data: Handle,
) -> Result<Function<'js>> {
    let env = FRAMES.with(|f| f.borrow().last().unwrap().env.clone());
    Function::new(ctx, name, 0, move |args| invoke(&env, cb, data, args))
}

#[repr(C)]
pub struct PropertyDescriptor {
    utf8name: *const c_char,
    name: Handle,
    method: Option<Callback>,
    getter: Option<Callback>,
    setter: Option<Callback>,
    value: Handle,
    pub(super) attributes: u32,
    data: Handle,
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_reference(
    env: Handle,
    value: Handle,
    count: u32,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let value = e.value(ctx, value)?;
        let reference = Reference::new(value, count).ok_or(INVALID)?;
        let id = allocate_id().ok_or(FAILURE)?;
        e.references.borrow_mut().insert(id, reference);
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_delete_reference(env: Handle, reference: Handle) -> Status {
    active(env, true, |e, _ctx| {
        let id = reference_id(reference)?;
        e.references.borrow_mut().remove(&id).ok_or(INVALID)?;
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_reference_ref(
    env: Handle,
    reference: Handle,
    result: *mut u32,
) -> Status {
    active(env, false, |e, ctx| {
        let mut references = e.references.borrow_mut();
        let reference = references
            .get_mut(&reference_id(reference)?)
            .ok_or(INVALID)?;
        if reference.count == 0 {
            reference.strong = e.js(reference.weak.value(ctx))?.map(Persistent::save);
        }
        reference.count = reference.count.checked_add(1).ok_or(FAILURE)?;
        if !result.is_null() {
            unsafe {
                output(result, reference.count)?;
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_reference_unref(
    env: Handle,
    reference: Handle,
    result: *mut u32,
) -> Status {
    active(env, false, |e, _ctx| {
        let mut references = e.references.borrow_mut();
        let reference = references
            .get_mut(&reference_id(reference)?)
            .ok_or(INVALID)?;
        reference.count = reference.count.checked_sub(1).ok_or(FAILURE)?;
        if reference.count == 0 {
            reference.strong = None;
        }
        if !result.is_null() {
            unsafe {
                output(result, reference.count)?;
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_reference_value(
    env: Handle,
    reference: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let value = {
            let references = e.references.borrow();
            let reference = references.get(&reference_id(reference)?).ok_or(INVALID)?;
            match &reference.strong {
                Some(value) => Some(e.js(value.value(ctx))?),
                None => e.js(reference.weak.value(ctx))?,
            }
        };
        let handle = value
            .map(|value| e.save(value))
            .transpose()?
            .unwrap_or(ptr::null_mut());
        unsafe { output(result, handle) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_open_escapable_handle_scope(
    env: Handle,
    result: *mut Handle,
) -> Status {
    active(env, true, |e, _ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let id = e
            .handles
            .borrow_mut()
            .arena
            .open_escapable_scope()
            .ok_or(FAILURE)?;
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_close_escapable_handle_scope(env: Handle, scope: Handle) -> Status {
    active(env, true, |e, _ctx| {
        let id = reference_id(scope)?;
        let base = FRAMES.with(|f| f.borrow().last().unwrap().implicit_depth);
        let mut handles = e.handles.borrow_mut();
        if handles.arena.scopes.len() <= base
            || handles.arena.scopes.last().is_none_or(|s| s.2.is_none())
            || !handles.close_scope(id)
        {
            return Err(SCOPE_MISMATCH);
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_escape_handle(
    env: Handle,
    scope: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, _ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let id = e
            .handles
            .borrow_mut()
            .arena
            .escape(reference_id(scope)?, reference_id(value)?)?;
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_string_latin1(
    env: Handle,
    value: *const c_char,
    length: usize,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if value.is_null() {
            return Err(INVALID);
        }
        let length = if length == usize::MAX {
            unsafe { CStr::from_ptr(value) }.to_bytes().len()
        } else {
            length
        };
        if length > isize::MAX as usize {
            return Err(INVALID);
        }
        let bytes = unsafe { std::slice::from_raw_parts(value.cast::<u8>(), length) };
        let units: Vec<u16> = bytes.iter().map(|&b| u16::from(b)).collect();
        unsafe { output(result, e.save(ctx.string_from_utf16(&units))?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_string_utf16(
    env: Handle,
    value: Handle,
    buf: *mut u16,
    size: usize,
    result: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let units = e.value(ctx, value)?.as_utf16().ok_or(STRING_EXPECTED)?;
        if buf.is_null() {
            return unsafe { output(result, units.len()) };
        }
        let len = units.len().min(size.saturating_sub(1));
        if size != 0 {
            for (index, &unit) in units[..len].iter().enumerate() {
                unsafe {
                    buf.add(index).write(unit);
                }
            }
            unsafe {
                buf.add(len).write(0);
            }
        }
        if !result.is_null() {
            unsafe {
                output(result, len)?;
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_string_latin1(
    env: Handle,
    value: Handle,
    buf: *mut c_char,
    size: usize,
    result: *mut usize,
) -> Status {
    active(env, false, |e, ctx| {
        let units = e.value(ctx, value)?.as_utf16().ok_or(STRING_EXPECTED)?;
        if buf.is_null() {
            return unsafe { output(result, units.len()) };
        }
        let len = units.len().min(size.saturating_sub(1));
        if size != 0 {
            for (index, &unit) in units[..len].iter().enumerate() {
                unsafe {
                    buf.add(index).write(unit as u8 as c_char);
                }
            }
            unsafe {
                buf.add(len).write(0);
            }
        }
        if !result.is_null() {
            unsafe {
                output(result, len)?;
            }
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_strict_equals(
    env: Handle,
    lhs: Handle,
    rhs: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let equal = e.value(ctx, lhs)?.strict_equals(&e.value(ctx, rhs)?);
        unsafe { output(result, equal) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_coerce_to_bool(
    env: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, value)?;
        unsafe { output(result, e.save(ctx.boolean(value.to_boolean()))?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_coerce_to_number(
    env: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, value)?;
        unsafe { output(result, e.save(ctx.number(e.js(value.to_number())?))?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_coerce_to_string(
    env: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, value)?;
        unsafe { output(result, e.save(ctx.string(&e.js(value.to_string())?))?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_coerce_to_object(
    env: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, value)?;
        unsafe { output(result, e.save(e.js(value.to_object())?.as_value())?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_property(
    env: Handle,
    object: Handle,
    key: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let value = e.js(object.get_property(e.value(ctx, key)?))?;
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_prototype(
    env: Handle,
    object: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let value = e.js(object.prototype())?;
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_set_property(
    env: Handle,
    object: Handle,
    key: Handle,
    value: Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        e.js(object.set_property(e.value(ctx, key)?, e.value(ctx, value)?))
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_has_property(
    env: Handle,
    object: Handle,
    key: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let key = e.value(ctx, key)?;

        let value = e.js(object.has_property(key, false))?;

        unsafe { output(result, value) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_has_own_property(
    env: Handle,
    object: Handle,
    key: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let key = e.value(ctx, key)?;
        if !key.is_string() && !key.is_symbol() {
            return Err(4);
        }
        let value = e.js(object.has_property(key, true))?;

        unsafe { output(result, value) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_delete_property(
    env: Handle,
    object: Handle,
    key: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let key = e.value(ctx, key)?;

        let value = e.js(object.delete_property(key))?;
        if result.is_null() {
            return Ok(());
        }
        unsafe { output(result, value) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_has_element(
    env: Handle,
    object: Handle,
    index: u32,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let value = e.js(object.has_property(ctx.number(f64::from(index)), false))?;

        unsafe { output(result, value) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_delete_element(
    env: Handle,
    object: Handle,
    index: u32,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let value = e.js(object.delete_property(ctx.number(f64::from(index))))?;
        if result.is_null() {
            return Ok(());
        }
        unsafe { output(result, value) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_define_properties(
    env: Handle,
    object: Handle,
    count: usize,
    properties: *const PropertyDescriptor,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        if count > isize::MAX as usize / std::mem::size_of::<PropertyDescriptor>()
            || (count != 0 && properties.is_null())
        {
            return Err(INVALID);
        }
        for index in 0..count {
            let p = unsafe { &*properties.add(index) };
            let key = if !p.utf8name.is_null() {
                ctx.string(&unsafe { text(p.utf8name, usize::MAX)? })
            } else {
                e.value(ctx, p.name)?
            };
            if !key.is_string() && !key.is_symbol() {
                return Err(4);
            }
            let name = key.as_string().unwrap_or_default();
            let get = p
                .getter
                .map(|cb| native_function(ctx, &name, cb, p.data))
                .transpose();
            let get = e.js(get)?;
            let set = p
                .setter
                .map(|cb| native_function(ctx, &name, cb, p.data))
                .transpose();
            let set = e.js(set)?;
            let value = if get.is_some() || set.is_some() {
                None
            } else if let Some(method) = p.method {
                Some(
                    e.js(native_function(ctx, &name, method, p.data))?
                        .as_value(),
                )
            } else if p.value.is_null() {
                Some(ctx.undefined())
            } else {
                Some(e.value(ctx, p.value)?)
            };
            let property = Property {
                value,
                get,
                set,
                writable: p.attributes & 1 != 0,
                enumerable: p.attributes & 2 != 0,
                configurable: p.attributes & 4 != 0,
            };
            e.js(object.define_descriptor(key, property))?;
        }
        Ok(())
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_error(
    env: Handle,
    code: Handle,
    message: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let message = e.value(ctx, message)?.as_string().ok_or(STRING_EXPECTED)?;
        let value = Error::message(message).into_value(ctx);
        if !code.is_null() {
            let code = e.value(ctx, code)?;
            if !code.is_string() {
                return Err(STRING_EXPECTED);
            }
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", code))?;
            }
        }
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_type_error(
    env: Handle,
    code: Handle,
    message: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let message = e.value(ctx, message)?.as_string().ok_or(STRING_EXPECTED)?;
        let value = Error::type_error(message).into_value(ctx);
        if !code.is_null() {
            let code = e.value(ctx, code)?;
            if !code.is_string() {
                return Err(STRING_EXPECTED);
            }
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", code))?;
            }
        }
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_range_error(
    env: Handle,
    code: Handle,
    message: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let message = e.value(ctx, message)?.as_string().ok_or(STRING_EXPECTED)?;
        let value = Error::range_error(message).into_value(ctx);
        if !code.is_null() {
            let code = e.value(ctx, code)?;
            if !code.is_string() {
                return Err(STRING_EXPECTED);
            }
            if let Some(object) = value.as_object() {
                e.js(object.define_hidden("code", code))?;
            }
        }
        unsafe { output(result, e.save(value)?) }
    })
}

// SAFETY: callers must obey the Node-API pointer and lifetime contracts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_error(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.value(ctx, value)?.has_util_brand("isNativeError"))
    })
}
