//! JSON is parsed as data and exported through a synthetic module, never evaluated as source.

use libjs_sys::libjs_rust::api::{self, Gc, JSONObject, Module};

use super::synthetic;
use crate::{
    runtime::host::{self, HostState},
    values::{Ctx, Error, Result, Value, utf16},
};

pub(crate) fn declare(ctx: Ctx<'_>, identity: &str, text: String) -> Result<Gc<Module>> {
    host::resolution(ctx)?
        .json_sources
        .borrow_mut()
        .insert(identity.into(), text);

    synthetic::create(ctx, identity, &["default"], |ctx, identity, exports| {
        let text = host::resolution(ctx)?
            .json_sources
            .borrow_mut()
            .remove(identity)
            .ok_or_else(|| Error::message(format!("{identity}: JSON source is unavailable")))?;

        // Node shares one parsed value between require() and JSON imports.
        let value = match super::commonjs::cached_json(ctx, identity)? {
            Some(value) => value,
            None => {
                let value = parse_json(ctx, identity, text)?;

                HostState::get(ctx.vm())?
                    .json
                    .borrow_mut(ctx.vm())
                    .insert(identity.to_owned(), value.raw());

                value
            }
        };

        exports.set("default", value)
    })
}

/// Parse the underlying value independently of the ESM wrapper.
pub(crate) fn parse_json<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    mut text: String,
) -> Result<Value<'js>> {
    if text.starts_with('\u{feff}') {
        text.drain(..3);
    }

    let source = utf16(&text);

    match JSONObject::parse_json(ctx.vm(), api::Utf16View::of_string(&source), None) {
        Ok(value) => Ok(Value::from_raw(ctx, value)),
        Err(thrown) => {
            let cause = Value::from_raw(ctx, thrown.value());

            // Prefix the parser's message with the file, as Node does.
            if let Some(object) = cause.as_object()
                && let Ok(message) = object.get::<String>("message")
            {
                object.set("message", format!("{identity}: {message}"))?;
            }

            Err(Error::throw(cause))
        }
    }
}
