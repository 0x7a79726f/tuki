//! Sharing WebAssembly objects with the other runtimes of this process, as `postMessage()`
//! and `workerData` do: a `Module` shares its compiled code, and a shared `Memory` and its
//! buffers share the memory's bytes. Every other WebAssembly object cannot be cloned.

use std::{ptr::NonNull, sync::Arc};

use libjs_sys::libjs_rust::api::{
    self, ArrayBuffer, ArrayBufferShared, DataBlock, DataBlockStorage, DeferGc,
    ExternalPrimitiveStorage, ForeignCellSlot, Gc, IntegrityLevel, Must,
};
use libjs_sys::libwasm_engine::{
    Module,
    runtime::{ExternValue, MemoryAddress, memory::SharedMemory},
};
use tuki_core::{
    structured_data::{SharedInterface, SharedState, data_clone_exception},
    values::{
        Ctx, Error, FromJs, Function, NativeObject, Object, Persistent, Result, Value, engine,
    },
};

use crate::{
    agent::{Agent, vm},
    entity::{self, Entity},
};

/// A SharedArrayBuffer of a shared memory, with the byte length the sender's buffer had.
struct MemoryBuffer {
    memory: Arc<SharedMemory>,
    byte_length: usize,
}

/// The JavaScript side of the WebAssembly namespace of a runtime: the maps from its
/// `Module` and other objects to their native handles, and the function that wraps a
/// handle in a new object.
pub(crate) struct WebAssemblyObjects {
    pub modules: Persistent,
    pub entities: Persistent,
    pub wrap: Persistent,
}

fn weak_map_value<'js>(
    ctx: Ctx<'js>,
    map: &Persistent,
    object: &Object<'js>,
) -> Result<Option<Value<'js>>> {
    let map = map.restore::<Object<'js>>(ctx)?.as_value();
    // SAFETY: Both values are rooted by their handles for the duration of the lookup.
    let (map, key) = unsafe { (engine::raw(&map), engine::raw(&object.as_value())) };
    let map = map
        .as_object()
        .downcast::<api::WeakMap>()
        .ok_or_else(|| Error::message("Invalid WebAssembly object registry"))?;

    // SAFETY: The value is a live cell of this runtime, which the wrapper roots.
    Ok(map
        .weak_map_get(key.as_object().upcast())
        .map(|value| unsafe { engine::wrap(ctx, value) }))
}

fn uncloneable(ctx: Ctx<'_>, interface: &str) -> Error {
    data_clone_exception(ctx, &format!("#<{interface}> could not be cloned."))
}

impl WebAssemblyObjects {
    fn wrap<'js>(&self, ctx: Ctx<'js>, kind: &str, handle: Value<'js>) -> Result<Value<'js>> {
        let wrap = self.wrap.restore::<Function<'js>>(ctx)?;

        wrap.call(ctx.undefined(), &[ctx.string(kind), handle])
    }

    fn memory_sharing(ctx: Ctx<'_>, memory: Arc<SharedMemory>) -> Result<MemoryAddress> {
        Agent::get(ctx)?.with_store(ctx, |store| Ok(store.allocate_memory_sharing(memory)))
    }
}

impl SharedInterface for WebAssemblyObjects {
    fn share(&self, ctx: Ctx<'_>, object: &Object<'_>) -> Result<Option<SharedState>> {
        if let Some(handle) = weak_map_value(ctx, &self.modules, object)? {
            let module = NativeObject::<Arc<Module>>::from_js(ctx, handle)?
                .borrow()?
                .clone();

            return Ok(Some(module));
        }

        let Some(handle) = weak_map_value(ctx, &self.entities, object)? else {
            return Ok(None);
        };

        match entity::get(&handle) {
            Some(Entity::Extern(ExternValue::Memory(address))) => {
                // SAFETY: The JS handle keeps the memory alive.
                match unsafe { address.get() }.shared() {
                    Some(shared) => Ok(Some(Arc::clone(shared) as SharedState)),
                    None => Err(uncloneable(ctx, "Memory")),
                }
            }
            Some(Entity::Instance(_)) => Err(uncloneable(ctx, "Instance")),
            Some(Entity::Extern(ExternValue::Global(_))) => Err(uncloneable(ctx, "Global")),
            Some(Entity::Extern(ExternValue::Table(_))) => Err(uncloneable(ctx, "Table")),
            Some(Entity::Extern(ExternValue::Tag(_))) => Err(uncloneable(ctx, "Tag")),
            Some(Entity::Extern(ExternValue::Function(_))) | None => Ok(None),
        }
    }

    fn revive<'js>(&self, ctx: Ctx<'js>, state: &SharedState) -> Result<Value<'js>> {
        if let Ok(module) = Arc::clone(state).downcast::<Module>() {
            let handle = NativeObject::new(ctx, module)?;

            return self.wrap(ctx, "module", handle.as_value());
        }

        let memory = Arc::clone(state)
            .downcast::<SharedMemory>()
            .map_err(|_| Error::message("Unknown shared WebAssembly object"))?;
        let address = Self::memory_sharing(ctx, memory)?;
        let handle = entity::wrap(ctx, Entity::Extern(ExternValue::Memory(address)));

        self.wrap(ctx, "memory", handle)
    }

    fn share_buffer(&self, _ctx: Ctx<'_>, buffer: Gc<ArrayBuffer>) -> Option<SharedState> {
        if !buffer.is_shared_array_buffer() {
            return None;
        }

        let handle = buffer.with_data_block(|block| match &block.byte_buffer {
            DataBlockStorage::External(storage) => Some(storage.handle()),
            _ => None,
        })?;
        let memory = SharedMemory::with_primitive_storage_handle(handle)?;

        Some(Arc::new(MemoryBuffer {
            memory,
            byte_length: buffer.byte_length(),
        }))
    }

    fn revive_buffer(
        &self,
        ctx: Ctx<'_>,
        state: &SharedState,
        _growable: bool,
    ) -> Result<Option<Gc<ArrayBuffer>>> {
        let Some(buffer) = state.downcast_ref::<MemoryBuffer>() else {
            return Ok(None);
        };
        let address = Self::memory_sharing(ctx, Arc::clone(&buffer.memory))?;

        // A memory only grows, so it still has every byte of the sender's buffer. Memory
        // buffers are never growable here, as Tuki has no toResizableBuffer().
        Ok(Some(shared_buffer(
            ctx,
            address,
            buffer.byte_length,
            false,
        )?))
    }
}

/// A SharedArrayBuffer of `byte_length` bytes over the shared memory at `address`. The
/// buffer keeps the memory alive. The `buffer` of a Memory object is frozen, unlike the
/// copies that messages create.
pub(crate) fn shared_buffer(
    ctx: Ctx<'_>,
    address: MemoryAddress,
    byte_length: usize,
    frozen: bool,
) -> Result<Gc<ArrayBuffer>> {
    let vm = vm(ctx);
    // SAFETY: The caller roots the memory, which is a memory of this runtime's store.
    let handle = unsafe { address.get() }.primitive_storage_handle();
    let realm = vm
        .current_realm()
        .ok_or_else(|| Error::message("No active realm"))?;

    Ok(DeferGc::scope(vm, |_| {
        let owner = ForeignCellSlot::empty();
        // The buffer keeps the memory cell alive, which keeps the shared memory alive.
        unsafe { owner.set(NonNull::new(address.cell().cast())) };
        let block = DataBlock::external(
            ExternalPrimitiveStorage::new(owner, handle, Some(byte_length)),
            ArrayBufferShared::Yes,
        );
        let buffer = ArrayBuffer::create_from_data_block(vm, realm, block);

        if frozen {
            buffer
                .set_integrity_level(vm, IntegrityLevel::Frozen)
                .must();
        }

        buffer
    }))
}
