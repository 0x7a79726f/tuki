use encoding_rs::{Decoder, DecoderResult, Encoding as WebEncoding};
use tuki_core::op;
use tuki_core::values::{Ctx, Error, JsString, NativeObject, Result, Uint8Array};

use crate::encoding::Encoding;

use tuki_core::bytes::with_bytes;

#[op]
pub fn node_encode<'js>(
    ctx: Ctx<'js>,
    value: JsString<'js>,
    encoding: String,
) -> Result<Uint8Array<'js>> {
    let encoding =
        Encoding::parse(&encoding).ok_or_else(|| Error::type_error("Unknown encoding"))?;
    let bytes = encoding
        .encode(&value.to_utf8())
        .map_err(Error::type_error)?;

    Uint8Array::new(ctx, &bytes)
}

#[op]
pub fn node_decode(bytes: Uint8Array<'_>, encoding: String) -> Result<String> {
    let encoding =
        Encoding::parse(&encoding).ok_or_else(|| Error::type_error("Unknown encoding"))?;

    // SAFETY: The private wrapper snapshots shared inputs, and decoding runs Rust only.
    unsafe { with_bytes(&bytes, |bytes| encoding.decode(bytes)) }
}

pub struct DecoderState {
    encoding: &'static WebEncoding,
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
) -> Result<NativeObject<'js, DecoderState>> {
    let encoding = WebEncoding::for_label_no_replacement(label.as_bytes())
        .ok_or_else(|| Error::range_error("Unsupported encoding label"))?;

    NativeObject::new(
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
pub fn text_decoder_encoding(state: NativeObject<'_, DecoderState>) -> Result<String> {
    Ok(state.borrow()?.encoding.name().to_ascii_lowercase())
}

#[op]
pub fn text_decode(
    state: NativeObject<'_, DecoderState>,
    bytes: Uint8Array<'_>,
    stream: bool,
) -> Result<String> {
    let result = {
        let mut state = state.borrow_mut()?;
        // SAFETY: Shared views are snapshotted by the wrapper. Decoder work cannot
        // re-enter JavaScript or mutate the backing allocation.
        unsafe { with_bytes(&bytes, |bytes| state.decode(bytes, stream)) }?
    };

    result.map_err(Error::type_error)
}

#[op]
pub fn utf8_byte_length(value: JsString<'_>) -> usize {
    value.utf8_len()
}

#[op]
pub fn validate_bytes(bytes: Uint8Array<'_>, utf8: bool) -> Result<bool> {
    // SAFETY: Shared views are snapshotted by the wrapper, and validation is Rust only.
    unsafe {
        with_bytes(&bytes, |bytes| {
            if utf8 {
                std::str::from_utf8(bytes).is_ok()
            } else {
                bytes.is_ascii()
            }
        })
    }
}
