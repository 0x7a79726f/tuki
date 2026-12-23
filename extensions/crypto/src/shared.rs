//! Structured serialization of `CryptoKey` objects, for `structuredClone()` and for
//! messages to the other runtimes of this process.
//!
//! https://w3c.github.io/webcrypto/#cryptokey-interface-clone
//! A copy has the same internal slots. It shares the immutable key material with the
//! original, and its other slots are serialized with the message.

use std::{rc::Rc, sync::Arc};

use libjs_sys::libjs_rust::api;
use tuki_core::{
    op,
    structured_data::{
        AgentMessage, SharedInterface, SharedState, deserialize_agent_message,
        register_shared_interface, serialize_agent_message,
    },
    values::{
        Ctx, Error, FromJs, Function, NativeObject, Object, Persistent, Result, Value, engine,
    },
};
use zeroize::Zeroizing;

use crate::ops::KeyMaterial;

/// The slots of a key, in the receiving runtime's terms.
struct SharedKey {
    bytes: Arc<Zeroizing<Vec<u8>>>,
    /// `[extractable, algorithm, usages]`.
    fields: AgentMessage,
}

/// The JavaScript side of the CryptoKey objects of a runtime: the map from each key to
/// `[handle, [extractable, algorithm, usages]]`, and the function that creates a key.
struct CryptoKeys {
    records: Persistent,
    create: Persistent,
}

impl CryptoKeys {
    fn record<'js>(&self, ctx: Ctx<'js>, object: &Object<'js>) -> Result<Option<Object<'js>>> {
        let map = self.records.restore::<Object<'_>>(ctx)?.as_value();
        // SAFETY: Both values are rooted by their handles for the duration of the lookup.
        let (map, key) = unsafe { (engine::raw(&map), engine::raw(&object.as_value())) };
        let map = map
            .as_object()
            .downcast::<api::WeakMap>()
            .ok_or_else(|| Error::message("Invalid CryptoKey registry"))?;

        // SAFETY: The value is a live cell of this runtime, which the wrapper roots.
        Ok(map
            .weak_map_get(key.as_object().upcast())
            .map(|value| unsafe { engine::wrap(ctx, value) })
            .and_then(|value| value.as_object()))
    }
}

impl SharedInterface for CryptoKeys {
    fn share(&self, ctx: Ctx<'_>, object: &Object<'_>) -> Result<Option<SharedState>> {
        let Some(record) = self.record(ctx, object)? else {
            return Ok(None);
        };
        let handle = record.get::<Value<'_>>("0")?;
        let bytes = NativeObject::<KeyMaterial>::from_js(ctx, handle)?
            .borrow()?
            .bytes
            .clone();
        let fields = serialize_agent_message(&record.get::<Value<'_>>("1")?)?;

        Ok(Some(Arc::new(SharedKey { bytes, fields })))
    }

    fn revive<'js>(&self, ctx: Ctx<'js>, state: &SharedState) -> Result<Value<'js>> {
        let key = Arc::clone(state)
            .downcast::<SharedKey>()
            .map_err(|_| Error::message("Unknown shared CryptoKey"))?;
        let handle = NativeObject::new(
            ctx,
            KeyMaterial {
                bytes: Arc::clone(&key.bytes),
            },
        )?;
        let fields = deserialize_agent_message(ctx, &key.fields)?;
        let create = self.create.restore::<Function<'js>>(ctx)?;

        create.call(ctx.undefined(), &[handle.as_value(), fields])
    }
}

/// Let structured serialization copy this runtime's `CryptoKey` objects. `records` maps
/// each key to its handle and slots, and `create(handle, fields)` creates a key.
#[op]
pub fn key_register_shared(ctx: Ctx<'_>, records: Object<'_>, create: Function<'_>) -> Result<()> {
    let keys = CryptoKeys {
        records: Persistent::save(records.as_value()),
        create: Persistent::save(create.as_value()),
    };

    register_shared_interface(ctx, "CryptoKey", Rc::new(keys))
}
