//! Classes, BigInt, dates, symbols, property enumeration and script execution.

use super::*;

fn constructor<'js>(
    ctx: Ctx<'js>,
    name: &str,
    callback: Callback,
    data: Handle,
) -> Result<Function<'js>> {
    let env = FRAMES.with(|frames| frames.borrow().last().unwrap().env.clone());
    let dispatch = Function::new(ctx, "nativeConstructorDispatch", 3, move |args| {
        let ctx = args.ctx();
        enter(&env, ctx, || {
            let this = env.save(args.get(0)).map_err(fail_status)?;
            let target = args.get(1);
            let new_target = if target.is_undefined() {
                ptr::null_mut()
            } else {
                env.save(target).map_err(fail_status)?
            };
            let argv = args
                .get(2)
                .as_object()
                .ok_or_else(|| Error::type_error("Invalid native argument list"))?;
            let length = Array::length(&argv)?;
            let mut handles = Vec::with_capacity(length as usize);
            for index in 0..length {
                let value: Value = argv.get_index(index as u32)?;
                handles.push(env.save(value).map_err(fail_status)?);
            }
            let id = allocate_id().ok_or_else(|| Error::message("Callback IDs exhausted"))?;
            FRAMES.with(|frames| {
                frames.borrow_mut().last_mut().unwrap().info = Some(CallbackInfo {
                    id,
                    this,
                    new_target,
                    args: handles,
                    data,
                })
            });
            let result = unsafe { callback(env.handle(), ptr::without_provenance_mut(id.get())) };
            if result.is_null() {
                Ok(ctx.undefined())
            } else {
                env.value(ctx, result).map_err(fail_status)
            }
        })
    })?;
    dispatch.constructor_wrapper(name)
}

fn low_word(bytes: &[u8]) -> u64 {
    let mut word = [0; 8];
    let bytes = &bytes[bytes.len().saturating_sub(8)..];
    word[8 - bytes.len()..].copy_from_slice(bytes);
    u64::from_be_bytes(word)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_define_class(
    env: Handle,
    name: *const c_char,
    length: usize,
    cb: Option<Callback>,
    data: Handle,
    count: usize,
    properties: *const PropertyDescriptor,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null()
            || count > isize::MAX as usize / std::mem::size_of::<PropertyDescriptor>()
            || (count != 0 && properties.is_null())
        {
            return Err(INVALID);
        }
        let name = unsafe { text(name, length)? };
        let function = e.js(constructor(ctx, &name, cb.ok_or(INVALID)?, data))?;
        let proto: Value = e.js(function.as_object().get("prototype"))?;
        let prototype = e.save(proto)?;
        let handle = e.save(function.as_value())?;
        for index in 0..count {
            let property = unsafe { properties.add(index) };
            let target = if unsafe { (*property).attributes } & (1 << 10) != 0 {
                handle
            } else {
                prototype
            };
            let status = unsafe { napi_define_properties(env, target, 1, property) };
            if status != OK {
                return Err(status);
            }
        }
        unsafe { output(result, handle) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_new_target(
    env: Handle,
    info: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |_e, _ctx| {
        let target = FRAMES
            .with(|frames| {
                frames
                    .borrow()
                    .last()?
                    .info
                    .as_ref()
                    .filter(|i| i.id.get() == info.addr())
                    .map(|i| i.new_target)
            })
            .ok_or(INVALID)?;
        unsafe { output(result, target) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_new_instance(
    env: Handle,
    function: Handle,
    argc: usize,
    argv: *const Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null()
            || argc > isize::MAX as usize / std::mem::size_of::<Handle>()
            || (argc != 0 && argv.is_null())
        {
            return Err(INVALID);
        }
        let function = e
            .value(ctx, function)?
            .as_function()
            .ok_or(FUNCTION_EXPECTED)?;
        let mut args = Vec::with_capacity(argc);
        for i in 0..argc {
            args.push(e.value(ctx, unsafe { argv.add(i).read() })?);
        }
        let value = e.js(function.construct(&args))?;
        unsafe { output(result, e.save(value)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_instanceof(
    env: Handle,
    object: Handle,
    constructor: Handle,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?;
        let constructor = e.value(ctx, constructor)?;
        if !constructor.is_function() {
            return Err(FUNCTION_EXPECTED);
        }
        unsafe { output(result, e.js(object.instance_of(&constructor))?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_symbol(
    env: Handle,
    description: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let description = if description.is_null() {
            None
        } else {
            Some(
                e.value(ctx, description)?
                    .as_utf16()
                    .ok_or(STRING_EXPECTED)?,
            )
        };
        unsafe { output(result, e.save(ctx.symbol(description.as_deref()))?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_bigint_int64(
    env: Handle,
    value: i64,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(
            result,
            e.save(ctx.bigint(value < 0, &value.unsigned_abs().to_be_bytes()))?,
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_bigint_uint64(
    env: Handle,
    value: u64,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.save(ctx.bigint(false, &value.to_be_bytes()))?)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_bigint_words(
    env: Handle,
    sign: i32,
    count: usize,
    words: *const u64,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if !matches!(sign, 0 | 1)
            || count > isize::MAX as usize / 8
            || (count != 0 && words.is_null())
        {
            return Err(INVALID);
        }
        let mut magnitude = Vec::with_capacity(count * 8);
        for i in (0..count).rev() {
            magnitude.extend_from_slice(&unsafe { words.add(i).read() }.to_be_bytes());
        }
        unsafe { output(result, e.save(ctx.bigint(sign != 0, &magnitude))?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_bigint_uint64(
    env: Handle,
    value: Handle,
    result: *mut u64,
    lossless: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() || lossless.is_null() {
            return Err(INVALID);
        }
        let (negative, bytes) = e.value(ctx, value)?.bigint_parts().ok_or(17)?;
        let word = low_word(&bytes);
        unsafe {
            output(result, if negative { word.wrapping_neg() } else { word })?;
            output(lossless, !negative && bytes.len() <= 8)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_bigint_int64(
    env: Handle,
    value: Handle,
    result: *mut i64,
    lossless: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() || lossless.is_null() {
            return Err(INVALID);
        }
        let (negative, bytes) = e.value(ctx, value)?.bigint_parts().ok_or(17)?;
        let word = low_word(&bytes);
        let exact = bytes.len() <= 8
            && if negative {
                word <= 1u64 << 63
            } else {
                word <= i64::MAX as u64
            };
        unsafe {
            output(
                result,
                if negative {
                    word.wrapping_neg() as i64
                } else {
                    word as i64
                },
            )?;
            output(lossless, exact)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_bigint_words(
    env: Handle,
    value: Handle,
    sign: *mut i32,
    count: *mut usize,
    words: *mut u64,
) -> Status {
    active(env, false, |e, ctx| {
        if count.is_null() {
            return Err(INVALID);
        }
        let (negative, bytes) = e.value(ctx, value)?.bigint_parts().ok_or(17)?;
        let total = bytes.len().div_ceil(8);
        if sign.is_null() && words.is_null() {
            return unsafe { output(count, total) };
        }
        if sign.is_null() || words.is_null() {
            return Err(INVALID);
        }
        let capacity = unsafe { count.read() };
        for (index, chunk) in bytes.rchunks(8).take(capacity).enumerate() {
            unsafe {
                words.add(index).write(low_word(chunk));
            }
        }
        unsafe {
            output(sign, i32::from(negative))?;
            output(count, total)
        }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_date(env: Handle, time: f64, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        let value = e.js(ctx.date(time))?;
        unsafe { output(result, e.save(value)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_is_date(env: Handle, value: Handle, result: *mut bool) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.value(ctx, value)?.date_value().is_some())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_date_value(
    env: Handle,
    value: Handle,
    result: *mut f64,
) -> Status {
    active(env, false, |e, ctx| unsafe {
        output(result, e.value(ctx, value)?.date_value().ok_or(18)?)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_run_script(
    env: Handle,
    script: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let source = e.value(ctx, script)?.as_utf16().ok_or(STRING_EXPECTED)?;
        let value = e.js(ctx.evaluate_script(&source))?;
        unsafe { output(result, e.save(value)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_property_names(
    env: Handle,
    object: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let names = e.js(object.property_names(true, 2 | 16, true))?;
        unsafe { output(result, e.save(names.as_value())?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_all_property_names(
    env: Handle,
    object: Handle,
    mode: i32,
    filter: u32,
    conversion: i32,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if !matches!(mode, 0 | 1) || filter & !31 != 0 || !matches!(conversion, 0 | 1) {
            return Err(INVALID);
        }
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        let names = e.js(object.property_names(mode == 0, filter, conversion == 1))?;
        unsafe { output(result, e.save(names.as_value())?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_object_freeze(env: Handle, object: Handle) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        e.js(object.set_integrity(true))
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_object_seal(env: Handle, object: Handle) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?.as_object().ok_or(OBJECT_EXPECTED)?;
        e.js(object.set_integrity(false))
    })
}
