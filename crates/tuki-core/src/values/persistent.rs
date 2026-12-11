use libjs_rust::api::{self, CellHeader, CellRoot};

use super::{Ctx, FromJs, Result, Value};

/// A value kept alive through a LibGC root, with no VM borrow.
///
/// Drop it before the runtime that created it. Restoring it into another runtime's
/// context is a logic error that core never performs.
pub(crate) struct RootedValue {
    value: api::Value,
    // Primitive values other than strings, symbols, and bigints have no cell.
    _root: Option<CellRoot<CellHeader>>,
}

impl RootedValue {
    pub(crate) fn new(value: api::Value) -> Self {
        let root = value.is_cell().then(|| CellRoot::new(value.as_cell()));

        Self { value, _root: root }
    }

    pub(crate) fn value(&self) -> api::Value {
        self.value
    }
}

/// A JavaScript value that outlives the current call, such as a callback kept by
/// native state. It roots the value until it is dropped.
///
/// Persistent values must be dropped before their runtime. Values retained by
/// extension state are released when the runtime is dropped.
pub struct Persistent(RootedValue);

impl Persistent {
    pub fn save(value: Value<'_>) -> Self {
        Self(RootedValue::new(value.raw()))
    }

    /// Restore the value in `ctx`, converting it to the requested type.
    pub fn restore<'js, T: FromJs<'js>>(&self, ctx: Ctx<'js>) -> Result<T> {
        T::from_js(ctx, self.value(ctx))
    }

    pub fn value<'js>(&self, ctx: Ctx<'js>) -> Value<'js> {
        Value::from_raw(ctx, self.0.value())
    }
}

impl Clone for Persistent {
    fn clone(&self) -> Self {
        Self(RootedValue::new(self.0.value()))
    }
}
