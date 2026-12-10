//! JSON is parsed as data and exported through a native module, never evaluated as source.

use rquickjs::{
    Ctx, Error, Module, Result,
    module::{Declarations, Declared, Exports, ModuleDef},
};

use super::resolver::ModuleResolution;

struct JsonModule;

impl ModuleDef for JsonModule {
    fn declare(declarations: &Declarations<'_>) -> Result<()> {
        declarations.declare("default")?;

        Ok(())
    }

    fn evaluate<'js>(ctx: &Ctx<'js>, exports: &Exports<'js>) -> Result<()> {
        let identity: String = exports.module().name()?;
        let state = ModuleResolution::state(ctx)?;
        let text = state
            .json_sources
            .borrow_mut()
            .remove(&identity)
            .ok_or_else(|| Error::new_loading_message(&identity, "JSON source is unavailable"))?;

        // Node shares one parsed value between require() and JSON imports.
        let value = match super::commonjs::cached_json(ctx, &identity)? {
            Some(value) => value,
            None => {
                let value = parse_json(ctx, &identity, text)?;

                state.commonjs.store_json(ctx, &identity, value.clone());

                value
            }
        };

        exports.export("default", value)?;

        Ok(())
    }
}

pub fn declare<'js>(ctx: &Ctx<'js>, identity: &str, text: String) -> Result<Module<'js, Declared>> {
    let state = ModuleResolution::state(ctx)?;

    state
        .json_sources
        .borrow_mut()
        .insert(identity.into(), text);

    let module = Module::declare_def::<JsonModule, _>(ctx.clone(), identity)?;

    state.install_meta(ctx, &module, identity)?;

    Ok(module)
}

/// Parse the underlying value independently of the ESM wrapper.
pub(crate) fn parse_json<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    mut text: String,
) -> Result<rquickjs::Value<'js>> {
    use rquickjs::{Value, qjs};
    use std::ffi::CString;

    if text.starts_with('\u{feff}') {
        text.drain(..3);
    }

    let input = match CString::new(text) {
        Ok(input) => input,
        Err(_) => {
            rquickjs::Exception::throw_syntax(ctx, "JSON input contains a literal NUL byte");

            let cause = ctx.catch();

            if let Some(object) = cause.as_object() {
                object.set(
                    "message",
                    format!("{identity}: JSON input contains a literal NUL byte"),
                )?;
            }

            return Err(ctx.throw(cause));
        }
    };
    let filename = CString::new(identity)?;
    // SAFETY: Strings are NUL terminated and remain alive for this synchronous
    // parser call on the owning context. JS_ParseJSON returns an owned value.
    let raw = unsafe {
        qjs::JS_ParseJSON(
            ctx.as_raw().as_ptr(),
            input.as_ptr(),
            input.as_bytes().len() as _,
            filename.as_ptr(),
        )
    };
    // SAFETY: The returned value belongs to this context and is consumed once.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        let cause = ctx.catch();

        if let Some(object) = cause.as_object() {
            let message: String = object.get("message")?;

            object.set("message", format!("{identity}: {message}"))?;
        }

        return Err(ctx.throw(cause));
    }

    Ok(value)
}
