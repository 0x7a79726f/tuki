//! GC-visible wrappers for LibWasm entities.
//!
//! A native handle traces its WASM cell. The WASM cell in turn traces its
//! cached native handle (as in Ladybird's WebAssembly bindings). This cycle
//! is collectible, unlike independent persistent roots.

use crate::agent::vm;
use libjs_sys::libjs_rust::api::{self, DeferGc, Gc, NativeFunction, Trace, Visitor};
use libjs_sys::libwasm_engine::runtime::{ExternValue, InstanceAddress, heap};
use std::{ffi::c_void, ptr::NonNull};
use tuki_core::values::{Ctx, Error, Result, Value, engine};

#[derive(Clone, Copy)]
pub(crate) enum Entity {
    Instance(InstanceAddress),
    Extern(ExternValue),
}

impl Entity {
    fn cell(self) -> NonNull<c_void> {
        let cell = match self {
            Self::Instance(address) => address.cell(),
            Self::Extern(ExternValue::Function(address)) => address.cell(),
            Self::Extern(ExternValue::Memory(address)) => address.cell(),
            Self::Extern(ExternValue::Global(address)) => address.cell(),
            Self::Extern(ExternValue::Table(address)) => address.cell(),
            Self::Extern(ExternValue::Tag(address)) => address.cell(),
        };
        NonNull::new(cell.cast()).expect("a live entity has a cell")
    }
}

// SAFETY: All Entity values are constructed from live handles in this VM's
// LibWasm store. Captures never change and trace their foreign cell.
unsafe impl Trace for Entity {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        unsafe { visitor.visit_foreign_cell(self.cell()) };
    }
}

pub(crate) fn wrap<'js>(ctx: Ctx<'js>, entity: Entity) -> Value<'js> {
    let vm = vm(ctx);
    let cell = entity.cell();
    DeferGc::scope(vm, |_| {
        // SAFETY: The entity is alive and belongs to this VM. Only this module
        // assigns host objects to entities in Tuki's store.
        let previous = unsafe { heap::host_object(cell.as_ptr()) };
        let object = if let Some(previous) = NonNull::new(previous.cast::<api::Object>()) {
            unsafe { Gc::from_non_null(previous) }
        } else {
            let function = NativeFunction::create_anonymous(
                vm,
                entity,
                |vm, _: &Entity| {
                    vm.throw_completion_with_message(
                        api::ErrorKind::TypeError,
                        "WebAssembly native handles cannot be called".into(),
                    )
                },
                0,
            );
            let object: Gc<api::Object> = function.upcast();
            unsafe {
                heap::set_host_object(cell.as_ptr().cast(), object.as_non_null().as_ptr().cast())
            };
            object
        };
        // SAFETY: The cell is live and GC is deferred until wrap roots it.
        unsafe { engine::wrap(ctx, api::Value::from_object(object)) }
    })
}

pub(crate) fn get(value: &Value<'_>) -> Option<Entity> {
    let raw = unsafe { engine::raw(value) };
    if !raw.is_object() {
        return None;
    }
    NativeFunction::captures_if::<Entity>(&raw.as_object()).copied()
}

pub(crate) fn external(value: &Value<'_>) -> Result<ExternValue> {
    match get(value) {
        Some(Entity::Extern(value)) => Ok(value),
        _ => Err(Error::type_error("Expected a WebAssembly entity")),
    }
}
