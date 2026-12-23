//! JavaScript values for native operations and extensions.
//!
//! These types wrap LibJS values with a `'js` lifetime tied to the VM borrow of the
//! current call, so they cannot be stored in runtime state or moved into futures.
//!
//! Every value roots its cell, including when stored in a Rust container.
//! Use [`Persistent`] when a value must survive the context lifetime. Runtime shutdown
//! revokes all roots, including handles deliberately leaked with `std::mem::forget`.

mod convert;
pub mod engine;
mod error;
#[doc(hidden)]
pub mod fast;
mod function;
mod native_object;
pub(crate) mod persistent;

use std::rc::Rc;

use persistent::RootedValue;

use libjs_sys::ak::Utf16String;
use libjs_sys::libjs_rust::api::{
    self, Array as RawArray, ArrayBuffer as RawArrayBuffer, DEFAULT_ATTRIBUTES, Gc, MarkedVec,
    PrimitiveString, Promise as RawPromise, PromiseState, PropertyKey, Realm, TypedArrayBase,
    Utf16View, Vm,
};

pub use convert::{FromArg, FromJs, IntoJs, IntoJsResult, JsString, Opt, Rest, This};
pub use error::{Error, NativeErrorKind, Result};
pub use function::{Arguments, Function};
pub use native_object::NativeObject;
pub use persistent::{Persistent, WeakPersistent};

/// The VM of the running call. Every value created through it belongs to that VM.
#[derive(Clone, Copy)]
pub struct Ctx<'js> {
    vm: &'js Vm,
    roots: &'js Rc<persistent::RootRegistry>,
}

impl<'js> Ctx<'js> {
    pub(crate) fn new(vm: &'js Vm) -> Result<Self> {
        Ok(Self::with_roots(
            vm,
            &crate::runtime::host::HostState::get(vm)?.roots,
        ))
    }

    pub(crate) fn with_roots(vm: &'js Vm, roots: &'js Rc<persistent::RootRegistry>) -> Self {
        Self { vm, roots }
    }

    pub(crate) fn roots(&self) -> &'js Rc<persistent::RootRegistry> {
        self.roots
    }

    pub(crate) fn ensure_same_vm(&self, other: Ctx<'_>) -> Result<()> {
        if std::ptr::eq(self.vm, other.vm) {
            Ok(())
        } else {
            Err(Error::type_error(
                "The JavaScript value belongs to another runtime",
            ))
        }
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

    /// A string of UTF-16 code units, which may include unpaired surrogates.
    pub fn string_from_utf16(&self, units: &[u16]) -> Value<'js> {
        let string = PrimitiveString::create(self.vm, Utf16String::from_utf16(units));

        Value::from_raw(*self, api::Value::from_string(string))
    }

    pub fn number(&self, number: f64) -> Value<'js> {
        Value::from_raw(*self, api::Value::from_f64(number))
    }

    pub fn bigint(&self, negative: bool, magnitude_be: &[u8]) -> Value<'js> {
        let value = api::BigInt::create_from_magnitude_bytes_be(self.vm, negative, magnitude_be);
        Value::from_raw(*self, api::Value::from_bigint(value))
    }

    pub fn symbol(&self, description: Option<&[u16]>) -> Value<'js> {
        use libjs_sys::libjs_rust::runtime::symbol::{Kind, Symbol};
        let symbol = Symbol::create(
            self.vm,
            description.map(Utf16String::from_utf16),
            Kind::Unique,
        );
        Value::from_raw(*self, api::Value::from_symbol(symbol))
    }

    pub fn date(&self, milliseconds: f64) -> Result<Value<'js>> {
        let date = api::Date::create(self.vm, self.realm()?, api::time_clip(milliseconds));
        Ok(Value::from_raw(*self, api::Value::from_object(date)))
    }

    pub fn evaluate_script(&self, source: &[u16]) -> Result<Value<'js>> {
        let source = Utf16String::from_utf16(source);
        let script =
            api::Script::parse_with_filename(self.vm, &source, self.realm()?, "tuki:native-script")
                .map_err(|errors| {
                    crate::module_loader::evaluation::parse_error("tuki:native-script", &errors)
                })?;
        self.vm
            .run_script(script, None)
            .map(|value| Value::from_raw(*self, value))
            .map_err(|error| Error::from_throw(*self, error))
    }

    pub fn boolean(&self, value: bool) -> Value<'js> {
        Value::from_raw(*self, api::Value::from_bool(value))
    }

    pub(crate) fn key(text: &str) -> PropertyKey {
        PropertyKey::from_utf8(text)
    }
}

/// Any JavaScript value.
#[derive(Clone)]
pub struct Value<'js> {
    ctx: Ctx<'js>,
    raw: api::Value,
    _root: Option<RootedValue>,
}

impl<'js> Value<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: api::Value) -> Self {
        let root = raw.is_cell().then(|| RootedValue::new(ctx, raw));

        Self {
            ctx,
            raw,
            _root: root,
        }
    }

    /// A value that the running native call's execution context keeps alive, such as
    /// one of its arguments. LibJS traces every context on the execution context stack,
    /// including in precise collections, and a `Value<'js>` cannot outlive the call. The
    /// value is rooted only when something needs a root that can outlive the call, such
    /// as a `Persistent`.
    pub(crate) fn from_call_frame(ctx: Ctx<'js>, raw: api::Value) -> Self {
        Self {
            ctx,
            raw,
            _root: None,
        }
    }

    fn with_root(ctx: Ctx<'js>, raw: api::Value, root: Option<RootedValue>) -> Self {
        Self {
            ctx,
            raw,
            _root: root,
        }
    }

    fn root(&self) -> RootedValue {
        self._root
            .clone()
            .unwrap_or_else(|| RootedValue::new(self.ctx, self.raw))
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

    /// JavaScript IsArray, including proxies and revoked-proxy exceptions.
    pub fn is_array(&self) -> Result<bool> {
        self.raw
            .is_array(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn is_string(&self) -> bool {
        self.raw.is_string()
    }

    pub fn is_number(&self) -> bool {
        self.raw.is_number()
    }

    pub fn is_symbol(&self) -> bool {
        self.raw.is_symbol()
    }

    pub fn is_bigint(&self) -> bool {
        self.raw.is_bigint()
    }

    pub fn bigint_parts(&self) -> Option<(bool, Vec<u8>)> {
        if !self.is_bigint() {
            return None;
        }
        let bigint = self.raw.as_bigint();
        Some((bigint.is_negative(), bigint.magnitude_to_bytes_be()))
    }

    pub fn date_value(&self) -> Option<f64> {
        self.as_object()?
            .raw
            .downcast::<api::Date>()
            .map(|date| date.date_value())
    }

    pub fn instance_of(&self, constructor: &Value<'js>) -> Result<bool> {
        self.ctx.ensure_same_vm(constructor.ctx())?;
        libjs_sys::libjs_rust::runtime::value::instance_of(self.ctx.vm, self.raw, constructor.raw)
            .map(|value| value.to_boolean())
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn as_utf16(&self) -> Option<Vec<u16>> {
        self.raw.is_string().then(|| {
            self.raw
                .as_string()
                .utf16_string_view()
                .code_units()
                .collect()
        })
    }

    pub fn strict_equals(&self, other: &Self) -> bool {
        if !std::ptr::eq(self.ctx.vm, other.ctx.vm) {
            return false;
        }
        match (self.as_number(), other.as_number()) {
            (Some(a), Some(b)) => a == b,
            _ => api::same_value(self.raw, other.raw),
        }
    }

    pub fn to_object(&self) -> Result<Object<'js>> {
        self.raw
            .to_object(self.ctx.vm)
            .map(|object| Object::from_raw(self.ctx, object))
            .map_err(|error| Error::from_throw(self.ctx, error))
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
        self.raw.is_object().then(|| Object {
            ctx: self.ctx,
            raw: self.raw.as_object(),
            _root: self._root.clone(),
        })
    }

    pub fn as_function(&self) -> Option<Function<'js>> {
        self.as_object()?.as_function()
    }

    /// Internal brand checks for node:util/types. Do not run JS or unwrap proxies.
    pub fn has_util_brand(&self, kind: &str) -> bool {
        use libjs_sys::libjs_rust::api::{
            AsyncGenerator, EcmascriptFunctionObject, FunctionKind, GeneratorObject, MapIterator,
            Promise, ProxyObject, SetIterator,
        };
        use libjs_sys::libjs_rust::runtime::module_namespace_object::ModuleNamespaceObject;
        let Some(object) = self.as_object() else {
            return false;
        };
        let raw = object.raw;
        match kind {
            "isNativeError" => raw.downcast::<api::Error>().is_some(),
            // Strict-mode arguments objects are ordinary objects that still carry the
            // [[ParameterMap]] slot, as Object.prototype.toString() reports.
            "isArgumentsObject" => raw.has_parameter_map(),
            "isAsyncFunction" => raw.downcast::<EcmascriptFunctionObject>().is_some_and(|f| {
                matches!(f.kind(), FunctionKind::Async | FunctionKind::AsyncGenerator)
            }),
            "isGeneratorFunction" => raw.downcast::<EcmascriptFunctionObject>().is_some_and(|f| {
                matches!(
                    f.kind(),
                    FunctionKind::Generator | FunctionKind::AsyncGenerator
                )
            }),
            "isGeneratorObject" => {
                raw.downcast::<GeneratorObject>().is_some()
                    || raw.downcast::<AsyncGenerator>().is_some()
            }
            "isMapIterator" => raw.downcast::<MapIterator>().is_some(),
            "isSetIterator" => raw.downcast::<SetIterator>().is_some(),
            "isModuleNamespaceObject" => raw.downcast::<ModuleNamespaceObject>().is_some(),
            "isPromise" => raw.downcast::<Promise>().is_some(),
            "isProxy" => raw.downcast::<ProxyObject>().is_some(),
            _ => false,
        }
    }

    /// The entries a Map or Set iterator has yet to produce, read without advancing it or
    /// running user code, and whether they are interleaved key and value pairs.
    pub fn collection_iterator_preview(&self) -> Option<(Vec<Value<'js>>, bool)> {
        use libjs_sys::libjs_rust::api::{MapIterator, SetIterator};

        let object = self.as_object()?;
        let (raw_values, is_key_value) =
            if let Some(iterator) = object.raw.downcast::<MapIterator>() {
                iterator.preview_entries()
            } else {
                object.raw.downcast::<SetIterator>()?.preview_entries()
            };

        let values = raw_values
            .into_iter()
            .map(|value| Value::from_raw(self.ctx, value))
            .collect();
        Some((values, is_key_value))
    }

    /// The target and handler of a proxy, read without running traps. A revoked proxy
    /// reports `null` for both, as V8 does.
    pub fn proxy_details(&self) -> Option<(Value<'js>, Value<'js>)> {
        use libjs_sys::libjs_rust::api::ProxyObject;

        let object = self.as_object()?;
        let proxy = object.raw.downcast::<ProxyObject>()?;

        if proxy.is_revoked() {
            return Some((
                Value::from_raw(self.ctx, api::Value::NULL),
                Value::from_raw(self.ctx, api::Value::NULL),
            ));
        }

        Some((
            Value::from_raw(self.ctx, api::Value::from_object(proxy.target())),
            Value::from_raw(self.ctx, api::Value::from_object(proxy.handler())),
        ))
    }

    /// Convert with JavaScript's `ToString`, which may run user code.
    pub fn to_string(&self) -> Result<String> {
        let string = self
            .raw
            .to_utf16_string(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(Utf16View::of_string(&string).to_utf8())
    }

    /// Convert with JavaScript's `ToNumber`, which may run user code.
    pub fn to_number(&self) -> Result<f64> {
        self.raw
            .to_double(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn to_boolean(&self) -> bool {
        self.raw.to_boolean()
    }

    /// Identity comparison, as JavaScript's `SameValue`.
    pub fn same_value(&self, other: &Value<'_>) -> bool {
        std::ptr::eq(self.ctx.vm, other.ctx.vm) && api::same_value(self.raw, other.raw)
    }
}

/// A JavaScript object.
#[derive(Clone)]
pub struct Object<'js> {
    ctx: Ctx<'js>,
    raw: Gc<api::Object>,
    _root: Option<RootedValue>,
}

impl<'js> Object<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<api::Object>) -> Self {
        Self {
            ctx,
            raw,
            _root: Some(RootedValue::new(ctx, api::Value::from_object(raw))),
        }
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

    pub fn new_null_prototype(ctx: Ctx<'js>) -> Result<Self> {
        let object = api::Object::create(ctx.vm, ctx.realm()?, None);
        Ok(Self::from_raw(ctx, object))
    }

    pub fn ctx(&self) -> Ctx<'js> {
        self.ctx
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
    }

    pub fn get<T: FromJs<'js>>(&self, key: &str) -> Result<T> {
        let value = self
            .raw
            .get(self.ctx.vm, &Ctx::key(key))
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        T::from_js(self.ctx, Value::from_raw(self.ctx, value))
    }

    pub fn get_property(&self, key: Value<'js>) -> Result<Value<'js>> {
        self.ctx.ensure_same_vm(key.ctx())?;
        let key = key
            .raw()
            .to_property_key(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        self.raw
            .get(self.ctx.vm, &key)
            .map(|value| Value::from_raw(self.ctx, value))
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn set_property(&self, key: Value<'js>, value: Value<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(key.ctx())?;
        self.ctx.ensure_same_vm(value.ctx())?;
        let key = key
            .raw()
            .to_property_key(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        self.raw
            .set(
                self.ctx.vm,
                &key,
                value.raw(),
                api::ShouldThrowExceptions::Yes,
            )
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        Ok(())
    }

    pub fn has_property(&self, key: Value<'js>, own: bool) -> Result<bool> {
        self.ctx.ensure_same_vm(key.ctx())?;
        let key = key
            .raw()
            .to_property_key(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        if own {
            self.raw.has_own_property(self.ctx.vm, &key)
        } else {
            self.raw.has_property(self.ctx.vm, &key)
        }
        .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn delete_property(&self, key: Value<'js>) -> Result<bool> {
        self.ctx.ensure_same_vm(key.ctx())?;
        let key = key
            .raw()
            .to_property_key(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        self.raw
            .internal_delete(self.ctx.vm, &key)
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn set_integrity(&self, freeze: bool) -> Result<()> {
        use libjs_sys::libjs_rust::runtime::object::IntegrityLevel;
        let level = if freeze {
            IntegrityLevel::Frozen
        } else {
            IntegrityLevel::Sealed
        };
        let success = self
            .raw
            .set_integrity_level(self.ctx.vm, level)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        if success {
            Ok(())
        } else {
            Err(Error::type_error("Could not set object integrity"))
        }
    }

    /// Collect property names in engine key order, optionally including prototypes.
    pub fn property_names(
        &self,
        inherited: bool,
        filter: u32,
        numbers_to_strings: bool,
    ) -> Result<Object<'js>> {
        let mut current = Some(self.clone());
        let mut seen: Vec<Value<'js>> = Vec::new();
        let mut names = Vec::new();
        while let Some(object) = current {
            let keys = object
                .raw
                .internal_own_property_keys(self.ctx.vm)
                .map_err(|error| Error::from_throw(self.ctx, error))?;
            for index in 0..keys.len() {
                let Some(key) = keys.get(index) else {
                    continue;
                };
                let key = Value::from_raw(self.ctx, key);
                if seen.iter().any(|previous| previous.strict_equals(&key)) {
                    continue;
                }
                seen.push(key.clone());
                if (filter & 8 != 0 && key.is_string()) || (filter & 16 != 0 && key.is_symbol()) {
                    continue;
                }
                let raw_key = key
                    .raw
                    .to_property_key(self.ctx.vm)
                    .map_err(|error| Error::from_throw(self.ctx, error))?;
                let descriptor = object
                    .raw
                    .internal_get_own_property(self.ctx.vm, &raw_key)
                    .map_err(|error| Error::from_throw(self.ctx, error))?;
                let Some(descriptor) = descriptor else {
                    continue;
                };
                if (filter & 1 != 0 && descriptor.writable != Some(true))
                    || (filter & 2 != 0 && descriptor.enumerable != Some(true))
                    || (filter & 4 != 0 && descriptor.configurable != Some(true))
                {
                    continue;
                }
                let key = if !numbers_to_strings && raw_key.is_number() {
                    let string = key.to_string()?;
                    self.ctx.number(
                        string
                            .parse::<u32>()
                            .map_err(|_| Error::message("Invalid indexed property"))?
                            as f64,
                    )
                } else {
                    key
                };
                names.push(key);
            }
            current = if inherited {
                object.prototype()?.as_object()
            } else {
                None
            };
        }
        Array::from_iter(self.ctx, names)
    }

    pub fn prototype(&self) -> Result<Value<'js>> {
        self.raw
            .internal_get_prototype_of(self.ctx.vm)
            .map(|prototype| {
                prototype.map_or_else(
                    || self.ctx.null(),
                    |object| Object::from_raw(self.ctx, object).as_value(),
                )
            })
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    /// Define a data or accessor property without invoking a mutable JS global.
    // Public API: the parameters mirror the fields of a property descriptor.
    #[allow(clippy::too_many_arguments)]
    pub fn define_descriptor(
        &self,
        key: Value<'js>,
        value: Option<Value<'js>>,
        get: Option<Function<'js>>,
        set: Option<Function<'js>>,
        writable: bool,
        enumerable: bool,
        configurable: bool,
    ) -> Result<()> {
        self.ctx.ensure_same_vm(key.ctx())?;
        if let Some(value) = &value {
            self.ctx.ensure_same_vm(value.ctx())?;
        }
        if let Some(get) = &get {
            self.ctx.ensure_same_vm(get.ctx())?;
        }
        if let Some(set) = &set {
            self.ctx.ensure_same_vm(set.ctx())?;
        }
        let key = key
            .raw()
            .to_property_key(self.ctx.vm)
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        let accessor = get.is_some() || set.is_some();
        let mut descriptor = api::PropertyDescriptor {
            enumerable: Some(enumerable),
            configurable: Some(configurable),
            ..Default::default()
        };
        if accessor {
            descriptor.get = Some(
                get.as_ref()
                    .and_then(|f| f.raw().downcast::<api::FunctionObject>()),
            );
            descriptor.set = Some(
                set.as_ref()
                    .and_then(|f| f.raw().downcast::<api::FunctionObject>()),
            );
        } else {
            descriptor.value = Some(value.as_ref().map_or(api::Value::UNDEFINED, Value::raw));
            descriptor.writable = Some(writable);
        }
        self.raw
            .define_property_or_throw(self.ctx.vm, &key, &mut descriptor)
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn get_index<T: FromJs<'js>>(&self, index: u32) -> Result<T> {
        let value = self
            .raw
            .get(self.ctx.vm, &PropertyKey::from(index))
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        T::from_js(self.ctx, Value::from_raw(self.ctx, value))
    }

    /// Assign with JavaScript's `Set`, which may run setters.
    pub fn set<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.ctx.ensure_same_vm(value.ctx())?;

        self.raw
            .set(
                self.ctx.vm,
                &Ctx::key(key),
                value.raw,
                api::ShouldThrowExceptions::Yes,
            )
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(())
    }

    /// Define an own enumerable, writable, configurable data property without
    /// consulting setters on the prototype chain.
    pub fn define<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.ctx.ensure_same_vm(value.ctx())?;

        self.raw
            .create_data_property_or_throw(self.ctx.vm, &Ctx::key(key), value.raw)
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(())
    }

    pub fn define_index<T: IntoJs<'js>>(&self, index: u32, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.ctx.ensure_same_vm(value.ctx())?;

        self.raw
            .create_data_property_or_throw(self.ctx.vm, &PropertyKey::from(index), value.raw)
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(())
    }

    /// Define a non-enumerable data property, as built-in methods are.
    pub fn define_hidden<T: IntoJs<'js>>(&self, key: &str, value: T) -> Result<()> {
        let value = value.into_js(self.ctx)?;

        self.ctx.ensure_same_vm(value.ctx())?;

        self.raw
            .define_direct_property(self.ctx.vm, &Ctx::key(key), value.raw, DEFAULT_ATTRIBUTES);

        Ok(())
    }

    /// JavaScript's `HasProperty`, including inherited properties.
    pub fn contains_key(&self, key: &str) -> Result<bool> {
        self.raw
            .has_property(self.ctx.vm, &Ctx::key(key))
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    pub fn is_function(&self) -> bool {
        self.as_value().is_function()
    }

    pub fn as_function(&self) -> Option<Function<'js>> {
        self.is_function().then(|| Function::from_object(self))
    }
}

/// A JavaScript array.
pub struct Array;

impl Array {
    /// Create an array from values kept alive by the caller.
    pub fn from_values<'js>(ctx: Ctx<'js>, values: &Values<'js>) -> Result<Object<'js>> {
        ctx.ensure_same_vm(values.ctx)?;

        let array = RawArray::create_from_list(ctx.vm, ctx.realm()?, &values.raw);

        Ok(Object::from_raw(ctx, array.upcast()))
    }

    pub fn from_iter<'js, T, I>(ctx: Ctx<'js>, items: I) -> Result<Object<'js>>
    where
        T: IntoJs<'js>,
        I: IntoIterator<Item = T>,
    {
        let items = items.into_iter();
        let values = Values::with_capacity(ctx, items.size_hint().0);

        for item in items {
            item.push_to(&values)?;
        }

        Self::from_values(ctx, &values)
    }

    /// The `length` of an array-like object, converted with `ToLength`.
    pub fn length(object: &Object<'_>) -> Result<u64> {
        api::length_of_array_like(object.ctx.vm, &object.raw)
            .map_err(|error| Error::from_throw(object.ctx, error))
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

    pub fn with_capacity(ctx: Ctx<'js>, capacity: usize) -> Self {
        Self {
            ctx,
            raw: MarkedVec::with_capacity(ctx.vm, capacity),
        }
    }

    pub fn push(&self, value: Value<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(value.ctx())?;
        self.raw.push(value.raw);

        Ok(())
    }

    /// Convert `item` and append it, without rooting strings separately.
    pub fn append<T: IntoJs<'js>>(&self, item: T) -> Result<()> {
        item.push_to(self)
    }

    /// Store a new string without a root of its own. The collector cannot run between
    /// creating the string and storing it, because pushing never allocates on the engine
    /// heap, and the list is scanned from then on.
    pub(crate) fn push_string(&self, text: &str) {
        let string = PrimitiveString::create_from_utf8(self.ctx.vm, text);

        self.raw.push(api::Value::from_string(string));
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
#[derive(Clone)]
pub struct Promise<'js> {
    ctx: Ctx<'js>,
    raw: Gc<RawPromise>,
    _root: Option<RootedValue>,
}

impl<'js> Promise<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<RawPromise>) -> Self {
        Self {
            ctx,
            raw,
            _root: Some(RootedValue::new(ctx, api::Value::from_object(raw))),
        }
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

        Some(Self {
            ctx: value.ctx,
            raw: promise,
            _root: object._root,
        })
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
    }

    /// Resolve with `value`, adopting the state of a thenable as `resolve()` does.
    pub fn resolve(&self, value: Value<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(value.ctx())?;
        self.raw.resolve(self.ctx.vm, value.raw);

        Ok(())
    }

    pub fn reject(&self, reason: Value<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(reason.ctx())?;
        self.raw.reject(self.ctx.vm, reason.raw);

        Ok(())
    }

    /// Attach reactions directly to the engine promise without invoking user-mutated then.
    pub fn observe(&self, fulfilled: Function<'js>, rejected: Function<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(fulfilled.ctx())?;
        self.ctx.ensure_same_vm(rejected.ctx())?;
        self.raw.perform_then(
            self.ctx.vm,
            fulfilled.as_value().raw(),
            rejected.as_value().raw(),
            None,
        );
        Ok(())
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
#[derive(Clone)]
pub struct Uint8Array<'js> {
    ctx: Ctx<'js>,
    raw: Gc<TypedArrayBase>,
    _root: Option<RootedValue>,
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
        Self {
            ctx,
            raw,
            _root: Some(RootedValue::new(ctx, api::Value::from_object(raw))),
        }
    }

    /// The view when `value` is a `Uint8Array`.
    pub fn from_value(value: Value<'js>) -> Option<Self> {
        let object = value.as_object()?;
        let view = object.raw.downcast::<TypedArrayBase>()?;

        (view.kind() == api::TypedArrayKind::Uint8Array).then(|| Self {
            ctx: value.ctx,
            raw: view,
            _root: object._root,
        })
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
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
#[derive(Clone)]
pub struct ArrayBuffer<'js> {
    ctx: Ctx<'js>,
    raw: Gc<RawArrayBuffer>,
    _root: Option<RootedValue>,
}

impl<'js> ArrayBuffer<'js> {
    pub fn zeroed(ctx: Ctx<'js>, length: usize) -> Result<Self> {
        let buffer =
            RawArrayBuffer::create(ctx.vm, ctx.realm()?, length, api::ArrayBufferShared::No)
                .map_err(|error| Error::from_throw(ctx, error))?;
        Ok(Self::from_raw(ctx, buffer))
    }

    fn from_raw(ctx: Ctx<'js>, raw: Gc<RawArrayBuffer>) -> Self {
        Self {
            ctx,
            raw,
            _root: Some(RootedValue::new(ctx, api::Value::from_object(raw))),
        }
    }

    pub fn from_value(value: Value<'js>) -> Option<Self> {
        let raw = value.as_object()?.raw.downcast::<RawArrayBuffer>()?;
        if raw.is_shared_array_buffer() {
            return None;
        }
        Some(Self::from_raw(value.ctx(), raw))
    }

    pub fn len(&self) -> usize {
        self.raw.byte_length()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn is_detached(&self) -> bool {
        self.raw.is_detached()
    }

    pub fn detach(&self) -> Result<()> {
        api::detach_array_buffer(self.ctx.vm, self.raw, None)
            .map_err(|error| Error::from_throw(self.ctx, error))
    }

    /// Return the native address of fixed, owned backing storage. The caller must
    /// retain the buffer and prevent transfer, detachment and concurrent access.
    /// Never construct a Rust reference across JavaScript execution.
    pub fn data_pointer(&self, offset: usize) -> Result<*mut u8> {
        if self.is_detached() {
            return Ok(std::ptr::null_mut());
        }
        if !self.raw.is_fixed_length()
            || self.raw.is_external()
            || self.raw.is_shared_array_buffer()
        {
            return Err(Error::type_error(
                "Only fixed owned buffer pointers are supported",
            ));
        }
        if offset > self.len() {
            return Err(Error::range_error("Invalid buffer offset"));
        }
        Ok(self.raw.with_data_block(|block| block.data_at(offset)))
    }

    pub fn typed_array(
        &self,
        kind: TypedArrayKind,
        length: usize,
        offset: usize,
    ) -> Result<Value<'js>> {
        let element_size = kind.element_size();
        if self.is_detached()
            || !offset.is_multiple_of(element_size)
            || length
                .checked_mul(element_size)
                .and_then(|bytes| bytes.checked_add(offset))
                .is_none_or(|end| end > self.len())
        {
            return Err(Error::range_error("Invalid typed array range"));
        }
        let view = api::create_typed_array_on_buffer(
            self.ctx.vm,
            self.ctx.realm()?,
            kind.raw(),
            length,
            self.raw,
        );
        view.set_byte_offset(self.ctx.vm, offset);
        Ok(Value::from_raw(self.ctx, api::Value::from_object(view)))
    }

    pub fn data_view(&self, length: usize, offset: usize) -> Result<Value<'js>> {
        if self.is_detached()
            || offset
                .checked_add(length)
                .is_none_or(|end| end > self.len())
        {
            return Err(Error::range_error("Invalid DataView range"));
        }
        let view = api::DataView::create(
            self.ctx.vm,
            self.ctx.realm()?,
            self.raw,
            api::ByteLength::Length(length),
            offset,
        );
        Ok(Value::from_raw(self.ctx, api::Value::from_object(view)))
    }

    pub fn new(ctx: Ctx<'js>, bytes: &[u8]) -> Result<Self> {
        let buffer = RawArrayBuffer::create_from_bytes(
            ctx.vm,
            ctx.realm()?,
            bytes,
            api::ArrayBufferShared::No,
        );

        Ok(Self {
            ctx,
            raw: buffer,
            _root: Some(RootedValue::new(ctx, api::Value::from_object(buffer))),
        })
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
    }
}

pub(crate) fn utf16(text: &str) -> Utf16String {
    Utf16String::from_utf8(text)
}

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypedArrayKind {
    Int8,
    Uint8,
    Uint8Clamped,
    Int16,
    Uint16,
    Int32,
    Uint32,
    Float32,
    Float64,
    BigInt64,
    BigUint64,
    Float16,
}

impl TypedArrayKind {
    fn raw(self) -> api::TypedArrayKind {
        use api::TypedArrayKind as K;
        match self {
            Self::Int8 => K::Int8Array,
            Self::Uint8 => K::Uint8Array,
            Self::Uint8Clamped => K::Uint8ClampedArray,
            Self::Int16 => K::Int16Array,
            Self::Uint16 => K::Uint16Array,
            Self::Int32 => K::Int32Array,
            Self::Uint32 => K::Uint32Array,
            Self::Float32 => K::Float32Array,
            Self::Float64 => K::Float64Array,
            Self::BigInt64 => K::BigInt64Array,
            Self::BigUint64 => K::BigUint64Array,
            Self::Float16 => K::Float16Array,
        }
    }

    fn from_raw(raw: api::TypedArrayKind) -> Self {
        use api::TypedArrayKind as K;
        match raw {
            K::Int8Array => Self::Int8,
            K::Uint8Array => Self::Uint8,
            K::Uint8ClampedArray => Self::Uint8Clamped,
            K::Int16Array => Self::Int16,
            K::Uint16Array => Self::Uint16,
            K::Int32Array => Self::Int32,
            K::Uint32Array => Self::Uint32,
            K::Float32Array => Self::Float32,
            K::Float64Array => Self::Float64,
            K::BigInt64Array => Self::BigInt64,
            K::BigUint64Array => Self::BigUint64,
            K::Float16Array => Self::Float16,
        }
    }

    fn element_size(self) -> usize {
        match self {
            Self::Int8 | Self::Uint8 | Self::Uint8Clamped => 1,
            Self::Int16 | Self::Uint16 | Self::Float16 => 2,
            Self::Int32 | Self::Uint32 | Self::Float32 => 4,
            _ => 8,
        }
    }
}

pub struct BufferView<'js> {
    pub buffer: ArrayBuffer<'js>,
    pub offset: usize,
    pub length: usize,
    pub byte_length: usize,
    pub kind: Option<TypedArrayKind>,
}

impl<'js> BufferView<'js> {
    pub fn from_value(value: Value<'js>) -> Option<Self> {
        let object = value.as_object()?;
        let ctx = value.ctx();
        if let Some(view) = object.raw.downcast::<TypedArrayBase>() {
            let buffer = ArrayBuffer::from_raw(ctx, view.viewed_array_buffer());
            if buffer.raw.is_shared_array_buffer() {
                return None;
            }
            let record = api::make_typed_array_with_buffer_witness_record(
                &view,
                api::ArrayBufferOrder::SeqCst,
            );
            let (offset, length, byte_length) = if api::is_typed_array_out_of_bounds(&record) {
                (0, 0, 0)
            } else {
                (
                    view.byte_offset(),
                    api::typed_array_length(&record),
                    api::typed_array_byte_length(&record),
                )
            };
            return Some(Self {
                buffer,
                offset,
                length,
                byte_length,
                kind: Some(TypedArrayKind::from_raw(view.kind())),
            });
        }
        let view = object.raw.downcast::<api::DataView>()?;
        let buffer = ArrayBuffer::from_raw(ctx, view.viewed_array_buffer());
        if buffer.raw.is_shared_array_buffer() {
            return None;
        }
        let record =
            api::make_data_view_with_buffer_witness_record(view, api::ArrayBufferOrder::SeqCst);
        let (offset, length) = if api::is_view_out_of_bounds(&record) {
            (0, 0)
        } else {
            (view.byte_offset(), api::get_view_byte_length(&record))
        };
        Some(Self {
            buffer,
            offset,
            length,
            byte_length: length,
            kind: None,
        })
    }
}
