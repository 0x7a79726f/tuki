//! JavaScript values for native operations and extensions.
//!
//! These types wrap LibJS values with a `'js` lifetime tied to the VM borrow of the
//! current call, so they cannot be stored in runtime state or moved into futures.
//!
//! LibJS finds live values by scanning the native stack. Values kept in local variables
//! and arguments are therefore safe while JavaScript runs or the heap allocates. A value
//! moved into Rust heap memory, such as a `Vec` or a `Box`, is invisible to the
//! collector. Keep collections of values in [`Values`] and long-lived values in
//! [`Persistent`].

mod convert;
mod error;
mod function;
mod native_object;
mod persistent;

use ak::Utf16String;
use libjs_rust::api::{
    self, Array as RawArray, ArrayBuffer as RawArrayBuffer, DEFAULT_ATTRIBUTES, Gc, MarkedVec,
    PrimitiveString, Promise as RawPromise, PromiseState, PropertyKey, Realm, TypedArrayBase,
    Utf16View, Vm,
};

pub use convert::{FromArg, FromJs, IntoJs, IntoJsResult, JsString, Opt, Rest, This};
pub use error::{Error, NativeErrorKind, Result};
pub use function::{Arguments, Function};
pub use native_object::NativeObject;
pub use persistent::Persistent;

/// The VM of the running call. Every value created through it belongs to that VM.
#[derive(Clone, Copy)]
pub struct Ctx<'js> {
    vm: &'js Vm,
}

impl<'js> Ctx<'js> {
    pub(crate) fn new(vm: &'js Vm) -> Self {
        Self { vm }
    }

    pub(crate) fn vm(&self) -> &'js Vm {
        self.vm
    }

    pub(crate) fn realm(&self) -> Result<Gc<Realm>> {
        self.vm
            .current_realm()
            .ok_or_else(|| Error::message("No JavaScript realm is active"))
    }

    pub fn global(&self) -> Result<Object<'js>> {
        Ok(Object::from_raw(*self, self.realm()?.global_object()))
    }

    pub fn undefined(&self) -> Value<'js> {
        Value::from_raw(*self, api::Value::UNDEFINED)
    }

    pub fn null(&self) -> Value<'js> {
        Value::from_raw(*self, api::Value::NULL)
    }

    pub fn string(&self, text: &str) -> Value<'js> {
        let string = PrimitiveString::create_from_utf8(self.vm, text);

        Value::from_raw(*self, api::Value::from_string(string))
    }

    pub fn number(&self, number: f64) -> Value<'js> {
        Value::from_raw(*self, api::Value::from_f64(number))
    }

    pub fn boolean(&self, value: bool) -> Value<'js> {
        Value::from_raw(*self, api::Value::from_bool(value))
    }

    pub(crate) fn key(text: &str) -> PropertyKey {
        PropertyKey::from_utf8(text)
    }
}

/// Any JavaScript value.
#[derive(Clone, Copy)]
pub struct Value<'js> {
    ctx: Ctx<'js>,
    raw: api::Value,
}

impl<'js> Value<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: api::Value) -> Self {
        Self { ctx, raw }
    }

    pub(crate) fn raw(&self) -> api::Value {
        self.raw
    }

    pub fn ctx(&self) -> Ctx<'js> {
        self.ctx
    }

    pub fn is_undefined(&self) -> bool {
        self.raw.is_undefined()
    }

    pub fn is_null(&self) -> bool {
        self.raw.is_null()
    }

    pub fn is_nullish(&self) -> bool {
        self.raw.is_nullish()
    }

    pub fn is_object(&self) -> bool {
        self.raw.is_object()
    }

    pub fn is_function(&self) -> bool {
        self.raw.is_function()
    }

    pub fn is_string(&self) -> bool {
        self.raw.is_string()
    }

    pub fn is_number(&self) -> bool {
        self.raw.is_number()
    }

    pub fn as_bool(&self) -> Option<bool> {
        self.raw.is_boolean().then(|| self.raw.as_bool())
    }

    pub fn as_number(&self) -> Option<f64> {
        self.raw.is_number().then(|| self.raw.as_f64())
    }

    /// The string's contents, converted to UTF-8 with lone surrogates replaced.
    pub fn as_string(&self) -> Option<String> {
        self.raw.is_string().then(|| self.raw.as_string().to_utf8())
    }

    pub fn as_object(&self) -> Option<Object<'js>> {
        self.raw
            .is_object()
            .then(|| Object::from_raw(self.ctx, self.raw.as_object()))
    }

    pub fn as_function(&self) -> Option<Function<'js>> {
        self.raw
            .is_function()
            .then(|| Function::from_raw(self.ctx, self.raw.as_object()))
    }

    /// Convert with JavaScript's `ToString`, which may run user code.
    pub fn to_string(&self) -> Result<String> {
        let string = self.raw.to_utf16_string(self.ctx.vm)?;

        Ok(Utf16View::of_string(&string).to_utf8())
    }

    /// Convert with JavaScript's `ToNumber`, which may run user code.
    pub fn to_number(&self) -> Result<f64> {
        Ok(self.raw.to_double(self.ctx.vm)?)
    }

    pub fn to_boolean(&self) -> bool {
        self.raw.to_boolean()
    }

    /// Identity comparison, as JavaScript's `SameValue`.
    pub fn same_value(&self, other: &Value<'_>) -> bool {
        api::same_value(self.raw, other.raw)
    }
}

/// A JavaScript object.
#[derive(Clone, Copy)]
pub struct Object<'js> {
    ctx: Ctx<'js>,
    raw: Gc<api::Object>,
}

impl<'js> Object<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<api::Object>) -> Self {
        Self { ctx, raw }
    }

    pub(crate) fn raw(&self) -> Gc<api::Object> {
        self.raw
    }

    /// An ordinary object inheriting from `Object.prototype`.
    pub fn new(ctx: Ctx<'js>) -> Result<Self> {
        let realm = ctx.realm()?;
        let object = api::Object::create(ctx.vm, realm, Some(realm.object_prototype()));

        Ok(Self::from_raw(ctx, object))
    }

    pub fn ctx(&self) -> Ctx<'js> {
        self.ctx
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::from_raw(self.ctx, api::Value::from_object(self.raw))
    }

    pub fn get<T: FromJs<'js>>(&self, key: &str) -> Result<T> {
        let value = self.raw.get(self.ctx.vm, &Ctx::key(key))?;

        T::from_js(self.ctx, Value::from_raw(self.ctx, value))
    }

    pub fn get_index<T: FromJs<'js>>(&self, index: u32) -> Result<T> {
        let value = self.raw.get(self.ctx.vm, &PropertyKey::from(index))?;

        T::from_js(self.ctx, Value::from_raw(self.ctx, value))
    }

    /// Assign with JavaScript's `Set`, which may run setters.
    pub fn set<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.raw.set(
            self.ctx.vm,
            &Ctx::key(key),
            value.raw,
            api::ShouldThrowExceptions::Yes,
        )?;

        Ok(())
    }

    /// Define an own enumerable, writable, configurable data property without
    /// consulting setters on the prototype chain.
    pub fn define<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.raw
            .create_data_property_or_throw(self.ctx.vm, &Ctx::key(key), value.raw)?;

        Ok(())
    }

    pub fn define_index<T: IntoJs<'js>>(&self, index: u32, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.raw.create_data_property_or_throw(
            self.ctx.vm,
            &PropertyKey::from(index),
            value.raw,
        )?;

        Ok(())
    }

    /// Define a non-enumerable data property, as built-in methods are.
    pub fn define_hidden<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.raw
            .define_direct_property(self.ctx.vm, &Ctx::key(key), value.raw, DEFAULT_ATTRIBUTES);

        Ok(())
    }

    /// JavaScript's `HasProperty`, including inherited properties.
    pub fn contains_key(&self, key: &str) -> Result<bool> {
        Ok(self.raw.has_property(self.ctx.vm, &Ctx::key(key))?)
    }

    pub fn is_function(&self) -> bool {
        self.as_value().is_function()
    }

    pub fn as_function(&self) -> Option<Function<'js>> {
        self.is_function()
            .then(|| Function::from_raw(self.ctx, self.raw))
    }
}

/// A JavaScript array.
pub struct Array;

impl Array {
    /// Create an array from values kept alive by the caller.
    pub fn from_values<'js>(ctx: Ctx<'js>, values: &Values<'js>) -> Result<Object<'js>> {
        let array = RawArray::create_from_list(ctx.vm, ctx.realm()?, &values.raw);

        Ok(Object::from_raw(ctx, array.upcast()))
    }

    pub fn from_iter<'js, T, I>(ctx: Ctx<'js>, items: I) -> Result<Object<'js>>
    where
        T: IntoJs<'js>,
        I: IntoIterator<Item = T>,
    {
        let values = Values::new(ctx);

        for item in items {
            values.push(item.into_js(ctx)?);
        }

        Self::from_values(ctx, &values)
    }

    /// The `length` of an array-like object, converted with `ToLength`.
    pub fn length(object: &Object<'_>) -> Result<u64> {
        Ok(api::length_of_array_like(object.ctx.vm, &object.raw)?)
    }
}

/// A growable list of values that stays visible to the garbage collector.
pub struct Values<'js> {
    ctx: Ctx<'js>,
    raw: MarkedVec<'js, api::Value>,
}

impl<'js> Values<'js> {
    pub fn new(ctx: Ctx<'js>) -> Self {
        Self {
            ctx,
            raw: MarkedVec::new(ctx.vm),
        }
    }

    pub fn push(&self, value: Value<'js>) {
        self.raw.push(value.raw);
    }

    pub fn get(&self, index: usize) -> Option<Value<'js>> {
        self.raw
            .get(index)
            .map(|value| Value::from_raw(self.ctx, value))
    }

    pub fn len(&self) -> usize {
        self.raw.len()
    }

    pub fn is_empty(&self) -> bool {
        self.raw.is_empty()
    }

    pub(crate) fn raw(&self) -> &MarkedVec<'js, api::Value> {
        &self.raw
    }
}

/// The settlement state of a promise.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromiseStatus {
    Pending,
    Fulfilled,
    Rejected,
}

/// A JavaScript promise created by native code.
#[derive(Clone, Copy)]
pub struct Promise<'js> {
    ctx: Ctx<'js>,
    raw: Gc<RawPromise>,
}

impl<'js> Promise<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<RawPromise>) -> Self {
        Self { ctx, raw }
    }

    pub(crate) fn raw(&self) -> Gc<RawPromise> {
        self.raw
    }

    pub fn new(ctx: Ctx<'js>) -> Result<Self> {
        Ok(Self::from_raw(
            ctx,
            RawPromise::create(ctx.vm, ctx.realm()?),
        ))
    }

    /// The promise when `value` is a native promise object.
    pub fn from_value(value: Value<'js>) -> Option<Self> {
        let object = value.as_object()?;
        let promise = object.raw.downcast::<RawPromise>()?;

        Some(Self::from_raw(value.ctx, promise))
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::from_raw(self.ctx, api::Value::from_object(self.raw))
    }

    /// Resolve with `value`, adopting the state of a thenable as `resolve()` does.
    pub fn resolve(&self, value: Value<'js>) {
        self.raw.resolve(self.ctx.vm, value.raw);
    }

    pub fn reject(&self, reason: Value<'js>) {
        self.raw.reject(self.ctx.vm, reason.raw);
    }

    pub fn status(&self) -> PromiseStatus {
        match self.raw.state() {
            PromiseState::Pending => PromiseStatus::Pending,
            PromiseState::Fulfilled => PromiseStatus::Fulfilled,
            PromiseState::Rejected => PromiseStatus::Rejected,
        }
    }

    /// The fulfillment value or rejection reason. Undefined while pending.
    pub fn result(&self) -> Value<'js> {
        Value::from_raw(self.ctx, self.raw.result())
    }

    /// Mark a rejection as observed, so it is not reported as unhandled.
    pub fn mark_handled(&self) {
        self.raw.mark_handled(self.ctx.vm);
    }
}

/// A `Uint8Array` or other view of binary data.
#[derive(Clone, Copy)]
pub struct Uint8Array<'js> {
    ctx: Ctx<'js>,
    raw: Gc<TypedArrayBase>,
}

impl<'js> Uint8Array<'js> {
    /// Create a `Uint8Array` that owns a copy of `bytes`.
    pub fn new(ctx: Ctx<'js>, bytes: &[u8]) -> Result<Self> {
        let realm = ctx.realm()?;
        let buffer =
            RawArrayBuffer::create_from_bytes(ctx.vm, realm, bytes, api::ArrayBufferShared::No);
        let view = api::Uint8Array::create_on_buffer(ctx.vm, realm, bytes.len(), buffer);

        Ok(Self::from_raw(ctx, view.upcast()))
    }

    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<TypedArrayBase>) -> Self {
        Self { ctx, raw }
    }

    /// The view when `value` is a `Uint8Array`.
    pub fn from_value(value: Value<'js>) -> Option<Self> {
        let object = value.as_object()?;
        let view = object.raw.downcast::<TypedArrayBase>()?;

        (view.kind() == api::TypedArrayKind::Uint8Array).then(|| Self::from_raw(value.ctx, view))
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::from_raw(self.ctx, api::Value::from_object(self.raw))
    }

    /// The number of bytes the view covers. Fails for a detached buffer.
    pub fn byte_length(&self) -> Result<usize> {
        if self.raw.viewed_array_buffer().is_detached() {
            return Err(Error::type_error("Detached ArrayBuffer"));
        }

        let record = api::make_typed_array_with_buffer_witness_record(
            &self.raw,
            api::ArrayBufferOrder::SeqCst,
        );

        Ok(api::typed_array_byte_length(&record))
    }

    pub(crate) fn raw(&self) -> Gc<TypedArrayBase> {
        self.raw
    }
}

/// A non-shared `ArrayBuffer`.
#[derive(Clone, Copy)]
pub struct ArrayBuffer<'js> {
    ctx: Ctx<'js>,
    raw: Gc<RawArrayBuffer>,
}

impl<'js> ArrayBuffer<'js> {
    pub fn new(ctx: Ctx<'js>, bytes: &[u8]) -> Result<Self> {
        let buffer = RawArrayBuffer::create_from_bytes(
            ctx.vm,
            ctx.realm()?,
            bytes,
            api::ArrayBufferShared::No,
        );

        Ok(Self { ctx, raw: buffer })
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::from_raw(self.ctx, api::Value::from_object(self.raw))
    }
}

pub(crate) fn utf16(text: &str) -> Utf16String {
    Utf16String::from_utf8(text)
}
