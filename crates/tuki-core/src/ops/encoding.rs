use encoding_rs::{Decoder, DecoderResult, Encoding as WebEncoding};
use rquickjs::{
    Class, Ctx, Exception, FromJs, IntoJs, JsLifetime, Result, TypedArray, Value, class::Trace,
};
use tuki_macros::op;

use crate::encoding::Encoding;

// Only trusted wrappers pass non-shared Uint8Array views to these private ops.
// Shared inputs are snapshotted in JavaScript before crossing this boundary.
pub(crate) fn with_bytes<T>(array: &TypedArray<'_, u8>, f: impl FnOnce(&[u8]) -> T) -> Result<T> {
    // SAFETY: The view roots its backing allocation. The closure performs Rust-only
    // work. No JS runs while the slice exists, so it cannot be mutated or detached.
    let bytes = unsafe { array.as_bytes() }
        .ok_or_else(|| Exception::throw_type(array.as_value().ctx(), "Detached ArrayBuffer"))?;

    Ok(f(bytes))
}

pub(crate) struct Bytes(pub Vec<u8>);

impl<'js> IntoJs<'js> for Bytes {
    fn into_js(self, ctx: &Ctx<'js>) -> Result<Value<'js>> {
        Ok(TypedArray::new(ctx.clone(), self.0)?.into_value())
    }
}

impl<'js> FromJs<'js> for Bytes {
    fn from_js(ctx: &Ctx<'js>, value: Value<'js>) -> Result<Self> {
        let array = TypedArray::<u8>::from_js(ctx, value)?;

        // Tokio must own a snapshot, not a pointer into mutable QuickJS memory.
        with_bytes(&array, |bytes| Self(bytes.to_vec()))
    }
}

#[op]
pub fn node_encode<'js>(
    ctx: Ctx<'js>,
    value: rquickjs::String<'js>,
    encoding: String,
) -> Result<TypedArray<'js, u8>> {
    let encoding = Encoding::parse(&encoding)
        .ok_or_else(|| Exception::throw_type(&ctx, "Unknown encoding"))?;
    let value = value.to_cstring()?.validate()?;
    let bytes = encoding
        .encode(value.as_str())
        .map_err(|error| Exception::throw_type(&ctx, &error))?;

    TypedArray::new(ctx, bytes)
}

#[op]
pub fn node_decode(ctx: Ctx<'_>, bytes: TypedArray<'_, u8>, encoding: String) -> Result<String> {
    let encoding = Encoding::parse(&encoding)
        .ok_or_else(|| Exception::throw_type(&ctx, "Unknown encoding"))?;

    with_bytes(&bytes, |bytes| encoding.decode(bytes))
}

#[derive(Trace, JsLifetime)]
#[rquickjs::class]
pub struct DecoderState {
    #[qjs(skip_trace)]
    encoding: &'static WebEncoding,
    #[qjs(skip_trace)]
    decoder: Decoder,
    fatal: bool,
    ignore_bom: bool,
    streaming: bool,
}

impl DecoderState {
    fn reset(&mut self) {
        self.decoder = if self.ignore_bom {
            self.encoding.new_decoder_without_bom_handling()
        } else {
            self.encoding.new_decoder_with_bom_removal()
        };
    }

    fn decode(&mut self, bytes: &[u8], stream: bool) -> std::result::Result<String, &'static str> {
        if !self.streaming {
            self.reset();
        }
        self.streaming = stream;

        let capacity = self
            .decoder
            .max_utf8_buffer_length(bytes.len())
            .ok_or("Decoded string too large")?;
        let mut output = String::new();
        output
            .try_reserve(capacity)
            .map_err(|_| "Decoded string too large")?;

        if self.fatal {
            let (result, _) =
                self.decoder
                    .decode_to_string_without_replacement(bytes, &mut output, !stream);
            if matches!(result, DecoderResult::Malformed(..)) {
                self.streaming = false;
                return Err("The encoded data is not valid for the selected encoding");
            }
        } else {
            let _ = self.decoder.decode_to_string(bytes, &mut output, !stream);
        }

        Ok(output)
    }
}

#[op]
pub fn create_text_decoder<'js>(
    ctx: Ctx<'js>,
    label: String,
    fatal: bool,
    ignore_bom: bool,
) -> Result<Class<'js, DecoderState>> {
    let encoding = WebEncoding::for_label_no_replacement(label.as_bytes())
        .ok_or_else(|| Exception::throw_range(&ctx, "Unsupported encoding label"))?;

    Class::instance(
        ctx,
        DecoderState {
            encoding,
            decoder: encoding.new_decoder_without_bom_handling(),
            fatal,
            ignore_bom,
            streaming: false,
        },
    )
}

#[op]
pub fn text_decoder_encoding(state: Class<'_, DecoderState>) -> Result<String> {
    Ok(state.try_borrow()?.encoding.name().to_ascii_lowercase())
}

#[op]
pub fn text_decode(
    ctx: Ctx<'_>,
    state: Class<'_, DecoderState>,
    bytes: TypedArray<'_, u8>,
    stream: bool,
) -> Result<String> {
    let result = {
        let mut state = state.try_borrow_mut()?;
        with_bytes(&bytes, |bytes| state.decode(bytes, stream))?
    };

    result.map_err(|message| Exception::throw_type(&ctx, message))
}

#[op]
pub fn utf8_byte_length(value: rquickjs::String<'_>) -> Result<usize> {
    Ok(value.to_cstring()?.len())
}

#[op]
pub fn validate_bytes(bytes: TypedArray<'_, u8>, utf8: bool) -> Result<bool> {
    with_bytes(&bytes, |bytes| {
        if utf8 {
            std::str::from_utf8(bytes).is_ok()
        } else {
            bytes.is_ascii()
        }
    })
}
