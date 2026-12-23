//! Conversions between Rust and JavaScript values at native call boundaries.

use libjs_sys::libjs_rust::api::{self, Utf16View};

use super::{
    ArrayBuffer, Ctx, Error, Function, NativeObject, Object, Promise, Result, Uint8Array, Value,
    Values, function::Arguments,
};

/// Convert a JavaScript value to a Rust value. Conversions check types rather than
/// coercing, so they never run user code.
pub trait FromJs<'js>: Sized {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self>;
}

/// Convert a Rust value to a JavaScript value.
pub trait IntoJs<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>>;

    /// Append the converted value to `values`, as arrays are built. Strings override this
    /// to store the engine value directly. The list is already visible to the collector,
    /// so rooting each element separately would only be undone right away.
    fn push_to(self, values: &Values<'js>) -> Result<()>
    where
        Self: Sized,
    {
        let value = self.into_js(values.ctx)?;

        values.push(value)
    }
}

/// An argument that may be absent or undefined.
pub struct Opt<T>(pub Option<T>);

/// The remaining arguments of a call.
pub struct Rest<'js>(pub Values<'js>);

/// The `this` value of a call.
pub struct This<T>(pub T);

/// Read one parameter of a native operation from the call's arguments.
pub trait FromArg<'js>: Sized {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self>;
}

impl<'js> FromArg<'js> for Ctx<'js> {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self> {
        Ok(arguments.ctx())
    }
}

impl<'js, T: FromJs<'js>> FromArg<'js> for This<T> {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self> {
        let ctx = arguments.ctx();

        Ok(This(T::from_js(ctx, arguments.this())?))
    }
}

impl<'js, T: FromJs<'js>> FromArg<'js> for Opt<T> {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self> {
        let ctx = arguments.ctx();
        let value = arguments.next();

        if value.is_undefined() {
            return Ok(Opt(None));
        }

        Ok(Opt(Some(T::from_js(ctx, value)?)))
    }
}

impl<'js> FromArg<'js> for Rest<'js> {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self> {
        let values = Values::new(arguments.ctx());

        while arguments.remaining() > 0 {
            values.push(arguments.next())?;
        }

        Ok(Rest(values))
    }
}

impl<'js, T: FromJs<'js>> FromArg<'js> for T {
    fn from_arg(arguments: &mut Arguments<'js>) -> Result<Self> {
        let ctx = arguments.ctx();
        let value = arguments.next();

        T::from_js(ctx, value)
    }
}

fn type_error<T>(expected: &str, value: &Value<'_>) -> Result<T> {
    let actual = if value.is_undefined() {
        "undefined"
    } else if value.is_null() {
        "null"
    } else if value.is_function() {
        "function"
    } else if value.is_object() {
        "object"
    } else if value.is_string() {
        "string"
    } else if value.is_number() {
        "number"
    } else if value.raw.is_boolean() {
        "boolean"
    } else if value.raw.is_bigint() {
        "bigint"
    } else {
        "symbol"
    };

    Err(Error::type_error(format!(
        "Expected {expected}, received {actual}"
    )))
}

impl<'js> FromJs<'js> for Value<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        Ok(value)
    }
}

impl<'js> FromJs<'js> for Object<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match value.as_object() {
            Some(object) => Ok(object),
            None => type_error("an object", &value),
        }
    }
}

impl<'js> FromJs<'js> for Function<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match value.as_function() {
            Some(function) => Ok(function),
            None => type_error("a function", &value),
        }
    }
}

impl<'js> FromJs<'js> for Promise<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match Promise::from_value(value.clone()) {
            Some(promise) => Ok(promise),
            None => type_error("a promise", &value),
        }
    }
}

impl<'js> FromJs<'js> for Uint8Array<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match Uint8Array::from_value(value.clone()) {
            Some(view) => Ok(view),
            None => type_error("a Uint8Array", &value),
        }
    }
}

impl<'js> FromJs<'js> for String {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match value.as_string() {
            Some(string) => Ok(string),
            None => type_error("a string", &value),
        }
    }
}

/// A JavaScript string, read without first converting it to UTF-8.
#[derive(Clone)]
pub struct JsString<'js> {
    value: Value<'js>,
}

impl<'js> JsString<'js> {
    /// Visit the string's UTF-16 code units, or its Latin-1 bytes when it is ASCII.
    pub fn with_view<R>(&self, visit: impl FnOnce(Utf16View<'_>) -> R) -> R {
        let string = self.value.raw.as_string();

        visit(string.resolved_utf16_string_view())
    }

    /// Copy the exact JavaScript code units, including unpaired surrogates.
    pub fn to_utf16_units(&self) -> Vec<u16> {
        self.with_view(|view| match view {
            Utf16View::Ascii(bytes) | Utf16View::Latin1(bytes) => {
                bytes.iter().copied().map(u16::from).collect()
            }
            Utf16View::Utf16(units) => units.to_vec(),
        })
    }

    pub fn to_utf8(&self) -> String {
        self.value.raw.as_string().to_utf8()
    }

    /// Visit UTF-8 text without copying ASCII strings. Other representations
    /// use a temporary conversion, replacing lone surrogates with U+FFFD.
    pub fn with_utf8<R>(&self, visit: impl FnOnce(&str) -> R) -> R {
        self.with_view(|view| {
            if let Utf16View::Ascii(bytes) = view
                && let Ok(text) = std::str::from_utf8(bytes)
            {
                return visit(text);
            }

            visit(&self.to_utf8())
        })
    }

    /// The UTF-8 length of the string, with lone surrogates counted as U+FFFD.
    pub fn utf8_len(&self) -> usize {
        self.with_view(|view| match view {
            Utf16View::Ascii(bytes) => bytes.len(),
            Utf16View::Latin1(bytes) => bytes
                .iter()
                .map(|byte| if byte.is_ascii() { 1 } else { 2 })
                .sum(),
            Utf16View::Utf16(units) => char::decode_utf16(units.iter().copied())
                .map(|character| character.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8())
                .sum(),
        })
    }

    pub fn as_value(&self) -> Value<'js> {
        self.value.clone()
    }
}

impl<'js> FromJs<'js> for JsString<'js> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        if value.is_string() {
            Ok(Self { value })
        } else {
            type_error("a string", &value)
        }
    }
}

impl<'js> FromJs<'js> for bool {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match value.as_bool() {
            Some(value) => Ok(value),
            None => type_error("a boolean", &value),
        }
    }
}

impl<'js> FromJs<'js> for f64 {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        match value.as_number() {
            Some(number) => Ok(number),
            None => type_error("a number", &value),
        }
    }
}

macro_rules! integer_from_js {
    ($($type:ty),*) => {
        $(
            impl<'js> FromJs<'js> for $type {
                fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
                    let number = f64::from_js(ctx, value)?;

                    // Callers validate ranges in JavaScript first. Like an `as` cast, this
                    // saturates out-of-range values and maps NaN to zero.
                    Ok(number as $type)
                }
            }
        )*
    };
}

integer_from_js!(i32, u32, i64, u64, usize);

impl<'js, T: FromJs<'js>> FromJs<'js> for Option<T> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        if value.is_nullish() {
            return Ok(None);
        }

        T::from_js(ctx, value).map(Some)
    }
}

/// Element types supported by the native operations' owned array conversions.
pub trait HostOwned {}

impl HostOwned for String {}
impl HostOwned for f64 {}
impl HostOwned for u32 {}
impl HostOwned for bool {}

impl<'js, T: FromJs<'js> + HostOwned> FromJs<'js> for Vec<T> {
    fn from_js(ctx: Ctx<'js>, value: Value<'js>) -> Result<Self> {
        ctx.ensure_same_vm(value.ctx())?;
        let Some(object) = value.as_object() else {
            return type_error("an array", &value);
        };

        if !value
            .raw
            .is_array(ctx.vm())
            .map_err(|error| Error::from_throw(ctx, error))?
        {
            return type_error("an array", &value);
        }

        let length = super::Array::length(&object)?;
        let length = u32::try_from(length).map_err(|_| Error::range_error("Array is too long"))?;
        let mut items = Vec::with_capacity(length as usize);

        for index in 0..length {
            items.push(object.get_index::<T>(index)?);
        }

        Ok(items)
    }
}

impl<'js> IntoJs<'js> for Value<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx())?;
        Ok(self)
    }
}

impl<'js> IntoJs<'js> for Object<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx())?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for Function<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx())?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for Promise<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx)?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for Uint8Array<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx)?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for ArrayBuffer<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.ctx)?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for JsString<'js> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.value.ctx())?;
        Ok(self.value)
    }
}

impl<'js, T: 'static> IntoJs<'js> for NativeObject<'js, T> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        ctx.ensure_same_vm(self.as_value().ctx())?;
        Ok(self.as_value())
    }
}

impl<'js> IntoJs<'js> for () {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.undefined())
    }
}

impl<'js> IntoJs<'js> for bool {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.boolean(self))
    }
}

impl<'js> IntoJs<'js> for String {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.string(&self))
    }

    fn push_to(self, values: &Values<'js>) -> Result<()> {
        values.push_string(&self);

        Ok(())
    }
}

impl<'js> IntoJs<'js> for &str {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.string(self))
    }

    fn push_to(self, values: &Values<'js>) -> Result<()> {
        values.push_string(self);

        Ok(())
    }
}

impl<'js> IntoJs<'js> for &String {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.string(self))
    }

    fn push_to(self, values: &Values<'js>) -> Result<()> {
        values.push_string(self);

        Ok(())
    }
}

impl<'js> IntoJs<'js> for f64 {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(ctx.number(self))
    }
}

impl<'js> IntoJs<'js> for i32 {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(Value::from_raw(ctx, api::Value::from_i32(self)))
    }
}

macro_rules! number_into_js {
    ($($type:ty),*) => {
        $(
            impl<'js> IntoJs<'js> for $type {
                fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
                    // JavaScript numbers are doubles. Integers above 2^53 lose precision.
                    Ok(ctx.number(self as f64))
                }
            }
        )*
    };
}

number_into_js!(u32, i64, u64, usize);

impl<'js, T: IntoJs<'js>> IntoJs<'js> for Option<T> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        match self {
            Some(value) => value.into_js(ctx),
            None => Ok(ctx.undefined()),
        }
    }
}

impl<'js, T: IntoJs<'js>> IntoJs<'js> for Vec<T> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(super::Array::from_iter(ctx, self)?.as_value())
    }
}

/// The return value of a native operation: a plain value or a `Result` of one.
pub trait IntoJsResult<'js> {
    fn into_js_result(self, ctx: Ctx<'js>) -> Result<Value<'js>>;
}

impl<'js, T: IntoJs<'js>> IntoJsResult<'js> for T {
    fn into_js_result(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        self.into_js(ctx)
    }
}

impl<'js, T: IntoJs<'js>, E: Into<Error>> IntoJsResult<'js> for std::result::Result<T, E> {
    fn into_js_result(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        self.map_err(Into::into)?.into_js(ctx)
    }
}
