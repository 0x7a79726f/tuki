use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
};

use libjs_sys::libjs_rust::api::{self, CellHeader, CellRoot, Gc, GcWeak, Module};
use rustc_hash::FxHashMap;

use super::{Ctx, Error, FromJs, Result, Value};

/// VM-owned roots are revoked before destruction, including forgotten public handles.
/// Every rooted value from a native call registers here, so the maps hash their
/// address keys with FxHash instead of SipHash. Addresses are not attacker-chosen.
#[derive(Default)]
pub(crate) struct RootRegistry {
    revoked: Cell<bool>,
    slots: RefCell<FxHashMap<usize, Weak<RootSlot>>>,
    modules: RefCell<FxHashMap<usize, Weak<ModuleRoot>>>,
    weak_values: RefCell<FxHashMap<usize, Weak<WeakSlot>>>,
}

impl RootRegistry {
    pub(crate) fn release(&self) {
        self.revoked.set(true);
        let weak_values = std::mem::take(&mut *self.weak_values.borrow_mut());
        for slot in weak_values.into_values().filter_map(|slot| slot.upgrade()) {
            slot.restore.borrow_mut().take();
        }
        let slots = std::mem::take(&mut *self.slots.borrow_mut());

        for slot in slots.into_values().filter_map(|slot| slot.upgrade()) {
            slot.root.borrow_mut().take();
        }

        let modules = std::mem::take(&mut *self.modules.borrow_mut());

        for slot in modules.into_values().filter_map(|slot| slot.upgrade()) {
            slot.root.borrow_mut().take();
        }
    }
}

pub(crate) struct ModuleRoot {
    root: RefCell<Option<CellRoot<Module>>>,
    registry: Weak<RootRegistry>,
}

impl ModuleRoot {
    pub(crate) fn new(ctx: Ctx<'_>, module: Gc<Module>) -> Rc<Self> {
        let registry = ctx.roots();
        let slot = Rc::new(Self {
            root: RefCell::new(Some(CellRoot::new(module))),
            registry: Rc::downgrade(registry),
        });

        registry
            .modules
            .borrow_mut()
            .insert(Rc::as_ptr(&slot) as usize, Rc::downgrade(&slot));

        slot
    }
}

impl Drop for ModuleRoot {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry
                .modules
                .borrow_mut()
                .remove(&(std::ptr::from_ref(self) as usize));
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
        Self(value.root())
    }

    pub fn restore<'js, T: FromJs<'js>>(&self, ctx: Ctx<'js>) -> Result<T> {
        T::from_js(ctx, self.value(ctx)?)
    }

    pub fn value<'js>(&self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        // The persistent handle already owns a revocable root. Sharing it keeps
        // the restored value alive without registering another root per access.
        Ok(Value::with_root(
            ctx,
            self.0.value(ctx)?,
            Some(self.0.clone()),
        ))
    }
}

type WeakRestore = dyn for<'js> Fn(Ctx<'js>) -> Option<Value<'js>>;

struct WeakSlot {
    restore: RefCell<Option<Box<WeakRestore>>>,
    registry: Weak<RootRegistry>,
}

impl Drop for WeakSlot {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry
                .weak_values
                .borrow_mut()
                .remove(&(std::ptr::from_ref(self) as usize));
        }
    }
}

/// A GC-aware weak reference to an object or non-registered symbol.
/// Like Persistent, its engine handle is revoked before VM destruction.
#[derive(Clone)]
pub struct WeakPersistent(Rc<WeakSlot>);

impl WeakPersistent {
    pub fn save(value: &Value<'_>) -> Option<Self> {
        let ctx = value.ctx();
        let raw = value.raw();
        if !api::can_be_held_weakly(raw) {
            return None;
        }
        let restore: Box<WeakRestore> = if raw.is_object() {
            let weak = GcWeak::new(ctx.vm().heap(), raw.as_object());
            Box::new(move |ctx| {
                weak.get()
                    .map(|cell| Value::from_raw(ctx, api::Value::from_object(cell)))
            })
        } else if raw.is_symbol() {
            let weak = GcWeak::new(ctx.vm().heap(), raw.as_symbol());
            Box::new(move |ctx| {
                weak.get()
                    .map(|cell| Value::from_raw(ctx, api::Value::from_symbol(cell)))
            })
        } else {
            return None;
        };
        let registry = ctx.roots();
        let slot = Rc::new(WeakSlot {
            restore: RefCell::new(Some(restore)),
            registry: Rc::downgrade(registry),
        });
        registry
            .weak_values
            .borrow_mut()
            .insert(Rc::as_ptr(&slot) as usize, Rc::downgrade(&slot));
        Some(Self(slot))
    }

    pub fn value<'js>(&self, ctx: Ctx<'js>) -> Result<Option<Value<'js>>> {
        let registry = self
            .0
            .registry
            .upgrade()
            .ok_or_else(|| Error::type_error("The JavaScript runtime was dropped"))?;
        if registry.revoked.get() || !Rc::ptr_eq(&registry, ctx.roots()) {
            return Err(Error::type_error("Invalid weak reference runtime"));
        }
        Ok(self
            .0
            .restore
            .borrow()
            .as_ref()
            .and_then(|restore| restore(ctx)))
    }
}
