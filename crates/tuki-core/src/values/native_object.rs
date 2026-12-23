use std::{
    any::type_name,
    cell::{Ref, RefCell, RefMut},
    marker::PhantomData,
};

use libjs_sys::libjs_rust::api::{self, Gc, NativeFunction, Trace, Visitor};

use super::persistent::RootedValue;
use super::{Ctx, Error, FromJs, Result, Value};

/// An opaque JavaScript object that owns Rust data of type `T`.
///
/// Built-ins keep these objects in private fields and pass them back to native
/// operations, which borrow the data. The object is a function that throws when
/// called; LibJS has no other host object type that its Rust API can create safely.
/// The data is dropped on the runtime thread when the object is collected or the
/// runtime is destroyed.
pub struct NativeObject<'js, T: 'static> {
    ctx: Ctx<'js>,
    raw: Gc<api::Object>,
    _root: Option<RootedValue>,
    _data: PhantomData<&'js T>,
}

impl<T> Clone for NativeObject<'_, T> {
    fn clone(&self) -> Self {
        Self {
            ctx: self.ctx,
            raw: self.raw,
            _root: self._root.clone(),
            _data: PhantomData,
        }
    }
}

struct Slot<T>(RefCell<T>);

// SAFETY: The data is 'static, so it cannot hold the lifetime-bound JavaScript values
// of this module. Persistent values and owned exceptions root themselves, so tracing
// reads no user state and needs to visit no cells.
unsafe impl<T: 'static> Trace for Slot<T> {
    fn trace<'c>(&'c self, _: &mut Visitor<'c>) {}
}

impl<'js, T: 'static> NativeObject<'js, T> {
    pub fn new(ctx: Ctx<'js>, data: T) -> Result<Self> {
        // Realm lookup also confirms that the call has an active realm.
        ctx.realm()?;

        let function = NativeFunction::create_anonymous(
            ctx.vm(),
            Slot(RefCell::new(data)),
            |vm, _: &Slot<T>| {
                vm.throw_completion_with_message(
                    api::ErrorKind::TypeError,
                    "Native state objects cannot be called".into(),
                )
            },
            0,
        );

        Ok(Self {
            ctx,
            raw: function.upcast(),
            _root: Some(RootedValue::new(ctx, api::Value::from_object(function))),
            _data: PhantomData,
        })
    }

    // The constructor and FromJs only produce objects with this slot type.
    fn slot(&self) -> Result<&Slot<T>> {
        NativeFunction::captures_if::<Slot<T>>(&self.raw)
            .ok_or_else(|| Error::type_error(format!("Expected native state {}", type_name::<T>())))
    }

    pub fn borrow(&self) -> Result<Ref<'_, T>> {
        self.slot()?
            .0
            .try_borrow()
            .map_err(|_| Error::message("Native state is already borrowed"))
    }

    pub fn borrow_mut(&self) -> Result<RefMut<'_, T>> {
        self.slot()?
            .0
            .try_borrow_mut()
            .map_err(|_| Error::message("Native state is already borrowed"))
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
    }
}

impl<'js, T: 'static> FromJs<'js> for NativeObject<'js, T> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;

        let object = value
            .as_object()
            .filter(|object| NativeFunction::captures_if::<Slot<T>>(&object.raw()).is_some())
            .ok_or_else(|| {
                Error::type_error(format!("Expected native state {}", type_name::<T>()))
            })?;

        Ok(Self {
            ctx,
            raw: object.raw(),
            _root: object._root.clone(),
            _data: PhantomData,
        })
    }
}
