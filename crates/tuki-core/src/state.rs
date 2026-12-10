//! Native state remains on the owning runtime thread, including non-Send values.

use rquickjs::{Ctx, Error, JsLifetime};
use std::{
    any::{Any, TypeId, type_name},
    cell::{Ref, RefCell, RefMut},
    collections::HashMap,
    rc::{Rc, Weak},
};

#[derive(Default)]
pub struct State(RefCell<HashMap<TypeId, Box<dyn Any>>>);

struct StateHandle(Weak<State>);

// SAFETY: The handle does not own JS values. Runtime-owned state is dropped before
// the context, and with_state cannot return a reference borrowed from that state.
unsafe impl<'js> JsLifetime<'js> for StateHandle {
    type Changed<'to> = Self;
}

fn borrowed() -> Error {
    Error::new_from_js_message(
        "runtime state",
        "native state",
        "Native state is already borrowed",
    )
}

fn missing<T>() -> Error {
    Error::new_from_js_message(
        "runtime state",
        type_name::<T>(),
        "Required native state is absent",
    )
}

impl State {
    pub(crate) fn insert_initial<T: 'static>(&mut self, value: T) {
        self.0.get_mut().insert(TypeId::of::<T>(), Box::new(value));
    }

    pub(crate) fn install(self: &Rc<Self>, ctx: &Ctx<'_>) -> rquickjs::Result<()> {
        ctx.store_userdata(StateHandle(Rc::downgrade(self)))?;

        Ok(())
    }

    pub fn insert<T: 'static>(&self, value: T) -> rquickjs::Result<Option<T>> {
        let old = self
            .0
            .try_borrow_mut()
            .map_err(|_| borrowed())?
            .insert(TypeId::of::<T>(), Box::new(value));

        old.map(|value| {
            value
                .downcast::<T>()
                .map(|value| *value)
                .map_err(|_| missing::<T>())
        })
        .transpose()
    }

    pub fn get<T: 'static>(&self) -> rquickjs::Result<Ref<'_, T>> {
        Ref::filter_map(self.0.try_borrow().map_err(|_| borrowed())?, |values| {
            values.get(&TypeId::of::<T>())?.downcast_ref()
        })
        .map_err(|_| missing::<T>())
    }

    pub fn get_mut<T: 'static>(&self) -> rquickjs::Result<RefMut<'_, T>> {
        RefMut::filter_map(self.0.try_borrow_mut().map_err(|_| borrowed())?, |values| {
            values.get_mut(&TypeId::of::<T>())?.downcast_mut()
        })
        .map_err(|_| missing::<T>())
    }

    pub fn remove<T: 'static>(&self) -> rquickjs::Result<Option<T>> {
        let value = self
            .0
            .try_borrow_mut()
            .map_err(|_| borrowed())?
            .remove(&TypeId::of::<T>());

        value
            .map(|value| {
                value
                    .downcast::<T>()
                    .map(|value| *value)
                    .map_err(|_| missing::<T>())
            })
            .transpose()
    }
}

/// Extract owned resources and release state guards before invoking JavaScript
/// or creating a future. Borrowed state cannot escape this closure.
pub fn with_state<R>(
    ctx: &Ctx<'_>,
    operation: impl FnOnce(&State) -> rquickjs::Result<R>,
) -> rquickjs::Result<R> {
    let state = ctx
        .userdata::<StateHandle>()
        .and_then(|handle| handle.0.upgrade())
        .ok_or_else(|| {
            Error::new_from_js_message("context", "runtime state", "Native state is unavailable")
        })?;

    operation(&state)
}
