//! Numeric JS/WASM conversions and synchronous imported functions.

use crate::{
    agent::{ActiveStore, vm},
    entity::{self, Entity},
};
use libjs_sys::libjs_rust::api::{self, BigInt, Gc, Vm};
use libjs_sys::libwasm_engine::{
    runtime::{
        self, ExternValue, HostFunction, HostOutcome, MarkedValues, Store, Trap, Value as WasmValue,
    },
    types::{FuncType, RefType, ValType},
};
use std::{cell::RefCell, ptr::NonNull, rc::Rc};
use tuki_core::values::{Ctx, Error, Result, Value, engine};

pub(crate) fn numeric(ty: ValType) -> bool {
    matches!(
        ty,
        ValType::I32 | ValType::I64 | ValType::F32 | ValType::F64
    )
}

pub(crate) fn numeric_type(name: &str) -> Result<ValType> {
    match name {
        "i32" => Ok(ValType::I32),
        "i64" => Ok(ValType::I64),
        "f32" => Ok(ValType::F32),
        "f64" => Ok(ValType::F64),
        _ => Err(Error::type_error("Unsupported WebAssembly value type")),
    }
}

pub(crate) fn from_js(value: &Value<'_>, ty: ValType) -> Result<WasmValue> {
    let ctx = value.ctx();
    let vm = vm(ctx);
    let raw = unsafe { engine::raw(value) };
    // The engine performs ECMAScript coercions, including ToInt32 and ToBigInt.
    let error = |throw| unsafe { engine::exception(ctx, throw) };
    Ok(match ty {
        ValType::I32 => WasmValue::I32(raw.to_i32(vm).map_err(error)?),
        ValType::I64 => WasmValue::I64(raw.to_bigint_int64(vm).map_err(error)?),
        ValType::F32 => WasmValue::F32((raw.to_double(vm).map_err(error)? as f32).to_bits()),
        ValType::F64 => WasmValue::F64(raw.to_double(vm).map_err(error)?.to_bits()),
        ValType::Ref(ty) if ty.nullable && value.is_null() => WasmValue::Ref(0),
        _ => {
            return Err(Error::type_error(
                "Unsupported WebAssembly reference or vector conversion",
            ));
        }
    })
}

pub(crate) fn to_js<'js>(ctx: Ctx<'js>, value: WasmValue) -> Result<Value<'js>> {
    Ok(match value {
        WasmValue::I32(value) => ctx.number(f64::from(value)),
        WasmValue::I64(value) => {
            let bigint = BigInt::create_from_i64(vm(ctx), value);
            unsafe { engine::wrap(ctx, api::Value::from_bigint(bigint)) }
        }
        WasmValue::F32(bits) => ctx.number(f64::from(f32::from_bits(bits))),
        WasmValue::F64(bits) => ctx.number(f64::from_bits(bits)),
        WasmValue::Ref(0) => ctx.null(),
        _ => {
            return Err(Error::type_error(
                "Unsupported WebAssembly reference or vector conversion",
            ));
        }
    })
}

pub(crate) fn table_type(name: &str) -> Result<RefType> {
    match name {
        "anyfunc" | "funcref" => Ok(RefType::FUNCREF),
        _ => Err(Error::type_error(
            "Unsupported WebAssembly table element type",
        )),
    }
}

pub(crate) fn table_ref(store: &Store, ty: RefType, value: &Value<'_>) -> Result<u64> {
    if value.is_null() && ty.nullable {
        return Ok(0);
    }
    if ty == RefType::FUNCREF
        && let Some(Entity::Extern(ExternValue::Function(address))) = entity::get(value)
    {
        return Ok(store.function_reference(address));
    }
    Err(Error::type_error(
        "Expected a compatible WebAssembly function or null",
    ))
}

pub(crate) fn table_value<'js>(
    ctx: Ctx<'js>,
    store: &Store,
    ty: RefType,
    bits: u64,
) -> Result<Value<'js>> {
    if bits == 0 {
        return Ok(ctx.null());
    }
    if ty == RefType::FUNCREF
        && let Some(address) = store.function_from_reference(bits)
    {
        return Ok(entity::wrap(
            ctx,
            Entity::Extern(ExternValue::Function(address)),
        ));
    }
    Err(Error::type_error("Unsupported WebAssembly table reference"))
}

/// A LibWasm host cell traces the imported JS callable, not a persistent root.
/// This is what permits an instance and callbacks referring back to it to die.
pub(crate) struct Host {
    pub vm: NonNull<Vm>,
    pub function: Gc<api::Object>,
    pub ty: FuncType,
    pub pending: Rc<RefCell<Option<Error>>>,
    pub active: ActiveStore,
}

/// Makes the store of a host call the active one, until dropped.
struct ActiveGuard<'a> {
    active: &'a ActiveStore,
    previous: Option<NonNull<Store>>,
}

impl<'a> ActiveGuard<'a> {
    fn new(active: &'a ActiveStore, store: &mut Store) -> Self {
        let previous = active.replace(Some(NonNull::from(store)));
        Self { active, previous }
    }
}

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        self.active.set(self.previous);
    }
}

impl Host {
    fn invoke(&self, arguments: &[WasmValue]) -> Result<MarkedValues> {
        // SAFETY: The host cell is invoked by its own store on the owning
        // thread. The heap traces function through visit_edges.
        let vm = unsafe { self.vm.as_ref() };
        let ctx = unsafe { engine::context(vm) }?;
        let callable = unsafe { engine::wrap(ctx, api::Value::from_object(self.function)) };
        let function = callable
            .as_function()
            .ok_or_else(|| Error::type_error("Expected callable import"))?;
        let args = arguments
            .iter()
            .map(|value| to_js(ctx, *value))
            .collect::<Result<Vec<_>>>()?;
        let result = function.call(ctx.undefined(), &args)?;
        let values = match self.ty.results.as_slice() {
            [] => Vec::new(),
            [ty] => vec![from_js(&result, *ty)?],
            types => {
                let result = result
                    .as_object()
                    .ok_or_else(|| Error::type_error("Expected multiple WebAssembly results"))?;
                let length: u32 = result.get("length")?;
                if length as usize != types.len() {
                    return Err(Error::type_error("Incorrect WebAssembly result count"));
                }
                let mut values = Vec::with_capacity(types.len());
                for (index, ty) in types.iter().enumerate() {
                    let value: Value<'_> = result.get_index(index as u32)?;
                    values.push(from_js(&value, *ty)?);
                }
                values
            }
        };
        // All supported host signatures have numeric parameters/results.
        Ok(MarkedValues::without_references(&values))
    }
}

impl HostFunction for Host {
    fn call(
        &self,
        store: &mut Store,
        arguments: &[WasmValue],
    ) -> std::result::Result<HostOutcome, Trap> {
        let guard = ActiveGuard::new(&self.active, store);
        let result = self.invoke(arguments);
        drop(guard);
        match result {
            Ok(result) => Ok(HostOutcome::Return(result)),
            Err(error) => {
                // Preserve the actual thrown JavaScript value through the
                // engine's trap path. It is cleared at the call boundary.
                drop(self.pending.replace(Some(error)));
                Err(Trap::Host("JavaScript import threw".into()))
            }
        }
    }

    fn visit_edges(&self, visitor: &runtime::heap::Visitor) {
        // SAFETY: The imported callable is a live cell of the same heap.
        unsafe { visitor.visit_foreign_cell(self.function.as_non_null().cast()) };
    }
}
