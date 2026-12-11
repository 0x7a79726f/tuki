use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::{Rc, Weak},
};

use libjs_rust::api::{self, CellHeader, CellRoot};

use super::{Ctx, Error, FromJs, Result, Value};

/// Roots that may escape a context are revoked before their VM is destroyed.
#[derive(Default)]
pub(crate) struct RootRegistry {
    revoked: Cell<bool>,
    slots: RefCell<HashMap<usize, Weak<RootSlot>>>,
}

impl RootRegistry {
    pub(crate) fn release(&self) {
        self.revoked.set(true);
        let slots = std::mem::take(&mut *self.slots.borrow_mut());

        for slot in slots.into_values().filter_map(|slot| slot.upgrade()) {
            slot.root.borrow_mut().take();
        }
    }
}

struct RootSlot {
    value: api::Value,
    root: RefCell<Option<CellRoot<CellHeader>>>,
    registry: Weak<RootRegistry>,
}

impl Drop for RootSlot {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry
                .slots
                .borrow_mut()
                .remove(&(std::ptr::from_ref(self) as usize));
        }
    }
}

#[derive(Clone)]
pub(crate) struct RootedValue(Rc<RootSlot>);

impl RootedValue {
    pub(crate) fn new(ctx: Ctx<'_>, value: api::Value) -> Self {
        let registry = ctx.roots();
        let slot = Rc::new(RootSlot {
            value,
            root: RefCell::new(value.is_cell().then(|| CellRoot::new(value.as_cell()))),
            registry: Rc::downgrade(registry),
        });

        registry
            .slots
            .borrow_mut()
            .insert(Rc::as_ptr(&slot) as usize, Rc::downgrade(&slot));

        Self(slot)
    }

    pub(crate) fn value(&self, ctx: Ctx<'_>) -> Result<api::Value> {
        let registry = self
            .0
            .registry
            .upgrade()
            .ok_or_else(|| Error::type_error("The JavaScript runtime was dropped"))?;

        if registry.revoked.get() {
            return Err(Error::type_error("The JavaScript runtime was dropped"));
        }

        if !Rc::ptr_eq(&registry, ctx.roots()) {
            return Err(Error::type_error(
                "The JavaScript value belongs to another runtime",
            ));
        }

        Ok(self.0.value)
    }
}

/// A rooted JavaScript value that can survive individual context calls.
/// Restoring it requires its original, live runtime. Dropping the runtime revokes
/// the root, so the handle can safely be dropped or cloned afterwards.
#[derive(Clone)]
pub struct Persistent(RootedValue);

impl Persistent {
    pub fn save(value: Value<'_>) -> Self {
        Self(RootedValue::new(value.ctx(), value.raw()))
    }

    pub fn restore<'js, T: FromJs<'js>>(&self, ctx: Ctx<'js>) -> Result<T> {
        T::from_js(ctx, self.value(ctx)?)
    }

    pub fn value<'js>(&self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(Value::from_raw(ctx, self.0.value(ctx)?))
    }
}
