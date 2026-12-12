use tuki_macros::op;

use crate::{
    runtime::host::{DomExceptionInterfaces, HostState},
    values::{Ctx, Error, Object, Result},
};

/// Record the core `DOMException` interfaces for structured serialization. Only
/// `tuki:core/dom-exception` calls this, once, while the runtime bootstraps.
#[op]
pub fn register_dom_exception(
    ctx: Ctx<'_>,
    dom_exception: Object<'_>,
    quota_exceeded_error: Object<'_>,
    fields: Object<'_>,
) -> Result<()> {
    let interfaces = DomExceptionInterfaces {
        dom_exception: dom_exception
            .raw()
            .downcast()
            .ok_or_else(|| Error::type_error("DOMException must be a function"))?,
        quota_exceeded_error: quota_exceeded_error
            .raw()
            .downcast()
            .ok_or_else(|| Error::type_error("QuotaExceededError must be a function"))?,
        fields: fields
            .raw()
            .downcast()
            .ok_or_else(|| Error::type_error("DOMException fields must be a WeakMap"))?,
    };
    let state = HostState::get(ctx.vm())?;

    if state.dom_exception.get().is_some() {
        return Err(Error::message("DOMException is already registered"));
    }

    state.dom_exception.set(Some(interfaces));

    Ok(())
}
