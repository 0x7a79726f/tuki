//! The WebAssembly JavaScript API over Ladybird's LibWasm engine.
//!
//! Uses the same pinned LibGC heap as LibJS. `node:wasi` implements WASI on top of it.

mod agent;
mod entity;
pub mod memory;
mod shared;
mod values;

use libjs_sys::libjs_rust::api::{
    self, ArrayBuffer as RawArrayBuffer, ArrayBufferShared, DataBlock, DeferGc,
    ExternalPrimitiveStorage, ForeignCellSlot, GcWeak, PrimitiveString,
};
use libjs_sys::libwasm_engine::{
    Module,
    module::{ExternalKind, ImportDescription},
    runtime::{ExternValue, InstantiationError},
    types::{AddressType, GlobalType, Limits, MemoryType, TableType},
};
use std::{ptr::NonNull, rc::Rc, sync::Arc};
use tuki_core::{
    bytes::Bytes,
    extension, op, ops,
    structured_data::register_shared_interface,
    values::{
        ArrayBuffer, Ctx, Error, Function, IntoJs, NativeObject, Object, Persistent, Promise,
        Result, Value, engine,
    },
};

use agent::{Agent, vm};
use entity::Entity;

fn external_kind(kind: ExternalKind) -> &'static str {
    match kind {
        ExternalKind::Function => "function",
        ExternalKind::Table => "table",
        ExternalKind::Memory => "memory",
        ExternalKind::Global => "global",
        ExternalKind::Tag => "tag",
    }
}

fn import_kind(description: ImportDescription) -> &'static str {
    match description {
        ImportDescription::Function(_) => "function",
        ImportDescription::Table(_) => "table",
        ImportDescription::Memory(_) => "memory",
        ImportDescription::Global(_) => "global",
        ImportDescription::Tag(_) => "tag",
    }
}

#[op]
fn wasm_set_error_factory(ctx: Ctx<'_>, factory: Function<'_>) -> Result<()> {
    Agent::get(ctx)?.set_error_factory(factory);
    Ok(())
}

/// Let messages share this runtime's `Module` and shared `Memory` objects. `modules` and
/// `entities` map the objects to their native handles, and `wrap(kind, handle)` creates a
/// new object for a handle.
#[op]
fn wasm_register_shared(
    ctx: Ctx<'_>,
    modules: Object<'_>,
    entities: Object<'_>,
    wrap: Function<'_>,
) -> Result<()> {
    let objects = shared::WebAssemblyObjects {
        modules: Persistent::save(modules.as_value()),
        entities: Persistent::save(entities.as_value()),
        wrap: Persistent::save(wrap.as_value()),
    };

    register_shared_interface(ctx, "WebAssembly", Rc::new(objects))
}

struct Compiled(std::result::Result<Arc<Module>, String>);
fn compile(bytes: Bytes) -> Compiled {
    Compiled(
        libjs_sys::libwasm_engine::compile(&bytes.0)
            .map(Arc::new)
            .map_err(|error| error.to_string()),
    )
}

impl<'js> IntoJs<'js> for Compiled {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        match self.0 {
            Ok(module) => NativeObject::new(ctx, module)?.into_js(ctx),
            Err(message) => Err(Agent::get(ctx)?.error(ctx, "CompileError", &message)),
        }
    }
}

#[op]
fn wasm_compile<'js>(ctx: Ctx<'js>, bytes: Bytes) -> Result<Value<'js>> {
    compile(bytes).into_js(ctx)
}

#[op]
fn wasm_compile_async<'js>(ctx: Ctx<'js>, bytes: Bytes) -> Result<Promise<'js>> {
    let jobs = Agent::get(ctx)?.jobs.clone();
    ops::spawn(ctx, async move {
        let permit = jobs
            .acquire_owned()
            .await
            .map_err(|error| error.to_string())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            compile(bytes)
        })
        .await
        .map_err(|error| error.to_string())
    })
}

#[op]
fn wasm_validate(bytes: Bytes) -> bool {
    libjs_sys::libwasm_engine::compile(&bytes.0).is_ok()
}

#[op]
fn wasm_module_imports(module: NativeObject<'_, Arc<Module>>) -> Result<Vec<Vec<String>>> {
    Ok(module
        .borrow()?
        .imports
        .iter()
        .map(|import| {
            vec![
                import.module.clone(),
                import.name.clone(),
                import_kind(import.description).to_owned(),
            ]
        })
        .collect())
}

#[op]
fn wasm_module_exports(module: NativeObject<'_, Arc<Module>>) -> Result<Vec<Vec<String>>> {
    Ok(module
        .borrow()?
        .exports
        .iter()
        .map(|export| vec![export.name.clone(), external_kind(export.kind).to_owned()])
        .collect())
}

#[op]
fn wasm_custom_sections<'js>(
    ctx: Ctx<'js>,
    module: NativeObject<'js, Arc<Module>>,
    name: String,
) -> Result<Vec<ArrayBuffer<'js>>> {
    let module = module.borrow()?;
    module
        .custom_sections
        .iter()
        .filter(|section| section.name == name)
        .map(|section| ArrayBuffer::new(ctx, module.bytes_of(&section.contents)))
        .collect()
}

#[op]
fn wasm_instantiate<'js>(
    ctx: Ctx<'js>,
    module: NativeObject<'js, Arc<Module>>,
    imports: Object<'js>,
) -> Result<Value<'js>> {
    let module = module.borrow()?.clone();
    let agent = Agent::get(ctx)?;
    // Do not let unsupported memory kinds reach external ArrayBuffer creation.
    if module
        .memory_space
        .iter()
        .any(|ty| ty.limits.address_type != AddressType::I32)
    {
        return Err(agent.error(ctx, "LinkError", "memory64 is not supported"));
    }
    if module
        .table_space
        .iter()
        .any(|ty| ty.limits.address_type != AddressType::I32)
    {
        return Err(agent.error(ctx, "LinkError", "table64 is not supported"));
    }

    // JS prepares this array, evaluating import object properties before the
    // store is borrowed. Keep all values rooted across allocation and start.
    let supplied = (0..module.imports.len())
        .map(|index| imports.get_index::<Value<'js>>(index as u32))
        .collect::<Result<Vec<_>>>()?;
    let raw_vm = vm(ctx);
    agent.with_store(ctx, |store| {
        let mut externs = Vec::with_capacity(supplied.len());
        let mut roots = Vec::with_capacity(supplied.len());
        for (import, value) in module.imports.iter().zip(&supplied) {
            let bad_import = || {
                agent.error(
                    ctx,
                    "LinkError",
                    &format!("Invalid import {}.{}", import.module, import.name),
                )
            };
            let external = if let Some(Entity::Extern(external)) = entity::get(value) {
                // LibWasm checks imported entity types and limits when linking.
                external
            } else {
                // Root any newly allocated entity before GC may run again.
                DeferGc::scope(raw_vm, |_| {
                    let external = match import.description {
                        ImportDescription::Function(index) => {
                            if !value.is_function() {
                                return Err(bad_import());
                            }
                            let ty = module.types[index as usize]
                                .as_func()
                                .ok_or_else(bad_import)?
                                .clone();
                            if !ty
                                .params
                                .iter()
                                .chain(&ty.results)
                                .all(|ty| values::numeric(*ty))
                            {
                                return Err(agent.error(
                                    ctx,
                                    "LinkError",
                                    "Non-numeric JS host function signatures are not supported",
                                ));
                            }
                            let raw = unsafe { engine::raw(value) };
                            let host = values::Host {
                                vm: NonNull::from(raw_vm),
                                function: raw.as_object(),
                                ty: ty.clone(),
                                pending: agent.pending.clone(),
                                active: agent.active.clone(),
                            };
                            ExternValue::Function(store.allocate_host_function(ty, Rc::new(host)))
                        }
                        ImportDescription::Global(ty)
                            if !ty.mutable && values::numeric(ty.value) =>
                        {
                            // The primitive global forms in the JS API.
                            let is_bigint = unsafe { engine::raw(value) }.is_bigint();
                            if !value.is_number() && !is_bigint {
                                return Err(bad_import());
                            }
                            ExternValue::Global(
                                store.allocate_global(ty, values::from_js(value, ty.value)?),
                            )
                        }
                        _ => return Err(bad_import()),
                    };
                    roots.push(entity::wrap(ctx, Entity::Extern(external)));
                    Ok(external)
                })?
            };
            externs.push(external);
        }
        let instance = store
            .instantiate(module, &externs)
            .map_err(|error| match error {
                InstantiationError::Link(message) => agent.error(ctx, "LinkError", &message),
                InstantiationError::Trap(trap) => agent.trap(ctx, trap),
            })?;
        Ok(entity::wrap(ctx, Entity::Instance(instance)))
    })
}

#[op]
fn wasm_instance_exports<'js>(ctx: Ctx<'js>, instance: Value<'js>) -> Result<Vec<Vec<Value<'js>>>> {
    let Some(Entity::Instance(address)) = entity::get(&instance) else {
        return Err(Error::type_error("Expected a WebAssembly instance"));
    };
    // The JS handle roots the instance, so all its export entities remain live.
    let instance = unsafe { address.get() };
    instance
        .module
        .exports
        .iter()
        .map(|export| {
            let external = instance
                .export(&export.name)
                .ok_or_else(|| Error::message("Missing WebAssembly export"))?;
            Ok(vec![
                ctx.string(&export.name),
                ctx.string(external_kind(export.kind)),
                entity::wrap(ctx, Entity::Extern(external)),
            ])
        })
        .collect()
}

#[op]
fn wasm_function_length(function: Value<'_>) -> Result<u32> {
    let ExternValue::Function(address) = entity::external(&function)? else {
        return Err(Error::type_error("Expected a WebAssembly function"));
    };
    Ok(unsafe { address.get() }.ty.params.len() as u32)
}

#[op]
fn wasm_invoke<'js>(ctx: Ctx<'js>, function: Value<'js>, args: Object<'js>) -> Result<Value<'js>> {
    let ExternValue::Function(address) = entity::external(&function)? else {
        return Err(Error::type_error("Expected a WebAssembly function"));
    };
    // Conversion can execute JS, so clone the type and convert before borrowing
    // the store. The function handle is rooted for the entire operation.
    let ty = unsafe { address.get() }.ty.clone();
    if !ty
        .params
        .iter()
        .chain(&ty.results)
        .all(|ty| values::numeric(*ty))
    {
        return Err(Error::type_error(
            "Non-numeric WebAssembly function signatures are not supported",
        ));
    }
    let mut arguments = Vec::with_capacity(ty.params.len());
    for (index, ty) in ty.params.iter().enumerate() {
        arguments.push(values::from_js(
            &args.get_index::<Value<'js>>(index as u32)?,
            *ty,
        )?);
    }
    let agent = Agent::get(ctx)?;
    agent.with_store(ctx, |store| {
        let result = store
            .invoke(address, &arguments)
            .map_err(|trap| agent.trap(ctx, trap))?;
        match &*result {
            [] => Ok(ctx.undefined()),
            [value] => values::to_js(ctx, *value),
            results => results
                .iter()
                .map(|value| values::to_js(ctx, *value))
                .collect::<Result<Vec<_>>>()?
                .into_js(ctx),
        }
    })
}

fn limits(initial: u32, maximum: Option<u32>, cap: u32, shared: bool) -> Result<Limits> {
    if initial > cap || maximum.is_some_and(|maximum| maximum < initial || maximum > cap) {
        return Err(Error::range_error("Invalid WebAssembly limits"));
    }
    Ok(Limits {
        min: u64::from(initial),
        max: maximum.map(u64::from),
        address_type: AddressType::I32,
        shared,
    })
}

#[op]
fn wasm_memory_new<'js>(
    ctx: Ctx<'js>,
    initial: u32,
    maximum: Option<u32>,
    shared: bool,
) -> Result<Value<'js>> {
    if shared && maximum.is_none() {
        return Err(Error::type_error(
            "WebAssembly.Memory(): If shared is true, maximum property should be defined.",
        ));
    }
    let ty = MemoryType {
        limits: limits(initial, maximum, 65536, shared)?,
    };
    Agent::get(ctx)?.with_store(ctx, |store| {
        let address = store
            .allocate_memory(ty)
            .ok_or_else(|| Error::range_error("WebAssembly memory allocation failed"))?;
        Ok(entity::wrap(
            ctx,
            Entity::Extern(ExternValue::Memory(address)),
        ))
    })
}

#[op]
fn wasm_memory_buffer<'js>(ctx: Ctx<'js>, memory: Value<'js>) -> Result<Value<'js>> {
    let ExternValue::Memory(address) = entity::external(&memory)? else {
        return Err(Error::type_error("Expected WebAssembly.Memory"));
    };
    let vm = vm(ctx);
    let agent = Agent::get(ctx)?;
    // A host import can read memory.buffer during execution. It does not
    // reborrow the store; the engine is stopped at the host-call boundary.
    let instance = unsafe { address.get() };
    if instance.ty.limits.address_type != AddressType::I32 {
        return Err(Error::type_error("Unsupported WebAssembly memory kind"));
    }
    let size = instance.size();
    let cached = agent.buffers.borrow().get(&address).and_then(GcWeak::get);
    // Another thread can grow a shared memory, which leaves the buffer it had at its old
    // length. The memory then gets a new buffer, as it does when this thread grows it.
    if let Some(buffer) = cached.filter(|buffer| buffer.byte_length() == size) {
        // The external block traces the same memory cell.
        return Ok(unsafe { engine::wrap(ctx, api::Value::from_object(buffer)) });
    }
    if instance.ty.limits.shared {
        let buffer = shared::shared_buffer(ctx, address, size, true)?;
        agent::cache_buffer(vm, &agent.buffers, address, buffer);
        return Ok(unsafe { engine::wrap(ctx, api::Value::from_object(buffer)) });
    }
    let handle = instance.primitive_storage_handle();
    let realm = vm
        .current_realm()
        .ok_or_else(|| Error::message("No active realm"))?;
    DeferGc::scope(vm, |_| {
        let owner = ForeignCellSlot::empty();
        // The buffer keeps the actual memory cell alive, even after the instance
        // or its JS Memory object is unreachable.
        unsafe { owner.set(NonNull::new(address.cell().cast())) };
        let block = DataBlock::external(
            ExternalPrimitiveStorage::new(owner, handle, Some(size)),
            ArrayBufferShared::No,
        );
        let buffer = RawArrayBuffer::create_from_data_block(vm, realm, block);
        buffer.set_detach_key(api::Value::from_string(PrimitiveString::create_from_utf8(
            vm,
            "WebAssembly.Memory",
        )));
        agent::cache_buffer(vm, &agent.buffers, address, buffer);
        Ok(unsafe { engine::wrap(ctx, api::Value::from_object(buffer)) })
    })
}

#[op]
fn wasm_memory_grow(ctx: Ctx<'_>, memory: Value<'_>, pages: u32) -> Result<u32> {
    let ExternValue::Memory(address) = entity::external(&memory)? else {
        return Err(Error::type_error("Expected WebAssembly.Memory"));
    };
    let agent = Agent::get(ctx)?;
    agent.with_store(ctx, |store| {
        let previous = store
            .memory_mut(address)
            .grow(u64::from(pages))
            .ok_or_else(|| Error::range_error("WebAssembly memory maximum exceeded"))?;
        agent::invalidate_buffer(vm(ctx), &agent.buffers, address);
        Ok(previous as u32)
    })
}

#[op]
fn wasm_global_new<'js>(
    ctx: Ctx<'js>,
    name: String,
    mutable: bool,
    value: Value<'js>,
) -> Result<Value<'js>> {
    let ty = GlobalType {
        value: values::numeric_type(&name)?,
        mutable,
    };
    let value = values::from_js(&value, ty.value)?;
    Agent::get(ctx)?.with_store(ctx, |store| {
        let address = store.allocate_global(ty, value);
        Ok(entity::wrap(
            ctx,
            Entity::Extern(ExternValue::Global(address)),
        ))
    })
}

#[op]
fn wasm_global_get<'js>(ctx: Ctx<'js>, global: Value<'js>) -> Result<Value<'js>> {
    let ExternValue::Global(address) = entity::external(&global)? else {
        return Err(Error::type_error("Expected WebAssembly.Global"));
    };
    values::to_js(ctx, unsafe { address.get() }.get())
}

#[op]
fn wasm_global_set(ctx: Ctx<'_>, global: Value<'_>, value: Value<'_>) -> Result<()> {
    let ExternValue::Global(address) = entity::external(&global)? else {
        return Err(Error::type_error("Expected WebAssembly.Global"));
    };
    let ty = unsafe { address.get() }.ty;
    if !ty.mutable {
        return Err(Error::type_error("WebAssembly global is immutable"));
    }
    let value = values::from_js(&value, ty.value)?;
    Agent::get(ctx)?.with_store(ctx, |store| {
        store.global_mut(address).set(value);
        Ok(())
    })
}

#[op]
fn wasm_table_new<'js>(
    ctx: Ctx<'js>,
    name: String,
    initial: u32,
    maximum: Option<u32>,
    value: Value<'js>,
) -> Result<Value<'js>> {
    let element = values::table_type(&name)?;
    let ty = TableType {
        element,
        limits: limits(initial, maximum, u32::MAX, false)?,
    };
    Agent::get(ctx)?.with_store(ctx, |store| {
        let value = values::table_ref(store, element, &value)?;
        let address = store
            .allocate_table(ty, value)
            .ok_or_else(|| Error::range_error("WebAssembly table allocation failed"))?;
        Ok(entity::wrap(
            ctx,
            Entity::Extern(ExternValue::Table(address)),
        ))
    })
}

#[op]
fn wasm_table_length(table: Value<'_>) -> Result<u32> {
    let ExternValue::Table(address) = entity::external(&table)? else {
        return Err(Error::type_error("Expected WebAssembly.Table"));
    };
    Ok(unsafe { address.get() }.elements.len() as u32)
}

fn table_address(table: &Value<'_>) -> Result<libjs_sys::libwasm_engine::runtime::TableAddress> {
    match entity::external(table)? {
        ExternValue::Table(address) => Ok(address),
        _ => Err(Error::type_error("Expected WebAssembly.Table")),
    }
}

#[op]
fn wasm_table_get<'js>(ctx: Ctx<'js>, table: Value<'js>, index: u32) -> Result<Value<'js>> {
    let address = table_address(&table)?;
    Agent::get(ctx)?.with_store(ctx, |store| {
        let table = store.table(address);
        let bits = *table
            .elements
            .get(index as usize)
            .ok_or_else(|| Error::range_error("WebAssembly table index out of bounds"))?;
        values::table_value(ctx, store, table.ty.element, bits)
    })
}

#[op]
fn wasm_table_set(ctx: Ctx<'_>, table: Value<'_>, index: u32, value: Value<'_>) -> Result<()> {
    let address = table_address(&table)?;
    Agent::get(ctx)?.with_store(ctx, |store| {
        let bits = values::table_ref(store, store.table(address).ty.element, &value)?;
        let element = store
            .table_mut(address)
            .elements
            .get_mut(index as usize)
            .ok_or_else(|| Error::range_error("WebAssembly table index out of bounds"))?;
        *element = bits;
        Ok(())
    })
}

#[op]
fn wasm_table_grow(ctx: Ctx<'_>, table: Value<'_>, delta: u32, value: Value<'_>) -> Result<u32> {
    let address = table_address(&table)?;
    Agent::get(ctx)?.with_store(ctx, |store| {
        let bits = values::table_ref(store, store.table(address).ty.element, &value)?;
        store
            .table_mut(address)
            .grow(u64::from(delta), bits)
            .map(|previous| previous as u32)
            .ok_or_else(|| Error::range_error("WebAssembly table maximum exceeded"))
    })
}

extension! {
    name = "wasm",
    dependencies = ["encoding"],
    grants = ["node-wasi"],
    state = agent::initialize,
    ops = [
        wasm_set_error_factory, wasm_register_shared, wasm_compile, wasm_compile_async, wasm_validate,
        wasm_module_imports, wasm_module_exports, wasm_custom_sections,
        wasm_instantiate, wasm_instance_exports, wasm_function_length, wasm_invoke,
        wasm_memory_new, wasm_memory_buffer, wasm_memory_grow,
        wasm_global_new, wasm_global_get, wasm_global_set,
        wasm_table_new, wasm_table_length, wasm_table_get, wasm_table_set, wasm_table_grow,
    ],
    modules = { tuki { Private "wasm/bootstrap" => ts("bootstrap.ts"), } },
    bootstrap = ["tuki:wasm/bootstrap"],
}
