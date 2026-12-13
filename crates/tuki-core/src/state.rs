//! Native state remains on the owning runtime thread, including non-Send values.

use std::{
    any::{Any, TypeId, type_name},
    cell::{Ref, RefCell, RefMut},
    collections::HashMap,
};

use crate::{
    runtime::host,
    values::{Ctx, Error, Result},
};

#[derive(Default)]
pub struct State(RefCell<HashMap<TypeId, Box<dyn Any>>>);

fn borrowed() -> Error {
    Error::message("Native state is already borrowed")
}

fn missing<T>() -> Error {
    Error::message(format!(
        "Required native state is absent: {}",
        type_name::<T>()
    ))
}

impl State {
    pub(crate) fn contains<T: 'static>(&self) -> Result<bool> {
        Ok(self
            .0
            .try_borrow()
            .map_err(|_| borrowed())?
            .contains_key(&TypeId::of::<T>()))
    }

    pub(crate) fn insert_initial<T: 'static>(&mut self, value: T) {
        self.0.get_mut().insert(TypeId::of::<T>(), Box::new(value));
    }

    /// Drop every value. Values may hold `Persistent` handles, so the runtime calls this
    /// before destroying its VM. Destructors run after the borrow ends.
    pub(crate) fn clear(&self) {
        let values = std::mem::take(&mut *self.0.borrow_mut());

        drop(values);
    }

    pub fn insert<T: 'static>(&self, value: T) -> Result<Option<T>> {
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

    pub fn get<T: 'static>(&self) -> Result<Ref<'_, T>> {
        Ref::filter_map(self.0.try_borrow().map_err(|_| borrowed())?, |values| {
            values.get(&TypeId::of::<T>())?.downcast_ref()
        })
        .map_err(|_| missing::<T>())
    }

    pub fn get_mut<T: 'static>(&self) -> Result<RefMut<'_, T>> {
        RefMut::filter_map(self.0.try_borrow_mut().map_err(|_| borrowed())?, |values| {
            values.get_mut(&TypeId::of::<T>())?.downcast_mut()
        })
        .map_err(|_| missing::<T>())
    }

    pub fn remove<T: 'static>(&self) -> Result<Option<T>> {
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
pub fn with_state<R>(ctx: Ctx<'_>, operation: impl FnOnce(&State) -> Result<R>) -> Result<R> {
    let state = host::state(ctx)?;

    operation(&state)
}
