use rquickjs::{Ctx, Exception, FromJs, IntoJs, Result, TypedArray, Value};

/// Borrow a rooted view without copying its backing bytes.
///
/// # Safety
///
/// The input must not be concurrently mutated. The closure must not run JavaScript
/// or otherwise mutate, detach, or resize the backing buffer. Snapshot shared inputs
/// in JavaScript before entering a native operation that uses this function.
pub unsafe fn with_bytes<T>(array: &TypedArray<'_, u8>, f: impl FnOnce(&[u8]) -> T) -> Result<T> {
    // SAFETY: The view roots its backing allocation. The closure performs Rust-only
    // work. No JS runs while the slice exists, so it cannot be mutated or detached.
    let bytes = unsafe { array.as_bytes() }
        .ok_or_else(|| Exception::throw_type(array.as_value().ctx(), "Detached ArrayBuffer"))?;

    Ok(f(bytes))
}

pub struct Bytes(pub Vec<u8>);

impl<'js> IntoJs<'js> for Bytes {
    fn into_js(self, ctx: &Ctx<'js>) -> Result<Value<'js>> {
        Ok(TypedArray::new(ctx.clone(), self.0)?.into_value())
    }
}

impl<'js> FromJs<'js> for Bytes {
    fn from_js(ctx: &Ctx<'js>, value: Value<'js>) -> Result<Self> {
        let array = TypedArray::<u8>::from_js(ctx, value)?;

        // SAFETY: This copies immediately without invoking JavaScript. The resulting
        // owned snapshot can move to Tokio without retaining engine memory.
        unsafe { with_bytes(&array, |bytes| Self(bytes.to_vec())) }
    }
}
