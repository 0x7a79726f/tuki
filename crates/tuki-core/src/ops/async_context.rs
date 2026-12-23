use tuki_macros::op;

use crate::{
    runtime::host::HostState,
    values::{Ctx, Error, Result, Value},
};

// These operations are private to trusted runtime modules.
#[op]
pub fn get_async_context(ctx: Ctx<'_>) -> Result<Value<'_>> {
    Ok(match HostState::get(ctx.vm())?.async_context.get() {
        Some(context) => {
            Value::from_raw(ctx, libjs_sys::libjs_rust::api::Value::from_object(context))
        }
        None => ctx.undefined(),
    })
}

#[op]
pub fn set_async_context(ctx: Ctx<'_>, value: Value<'_>) -> Result<()> {
    let context = if value.is_undefined() {
        None
    } else {
        Some(
            value
                .as_object()
                .ok_or_else(|| Error::type_error("Invalid async context"))?
                .raw(),
        )
    };
    HostState::get(ctx.vm())?.async_context.set(context);
    Ok(())
}
