//! Stateful compression with flate2's zlib-rs backend and the pure Rust Brotli codec.
use brotli::enc::{
    StandardAlloc,
    encode::{BrotliEncoderOperation, BrotliEncoderParameter, BrotliEncoderStateStruct},
};
use brotli::{BrotliDecompressStream, BrotliResult, BrotliState};
use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use std::sync::{Arc, Mutex};
use tokio::sync::Semaphore;
use tuki_core::{
    bytes::Bytes,
    extension, op, ops, state,
    values::{Ctx, Error, NativeObject, Promise, Result},
};

const BLOCK: usize = 16 * 1024;
struct Jobs(Arc<Semaphore>);

fn initialize(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(Jobs(Arc::new(Semaphore::new(4))))?;
        Ok(())
    })
}

enum Codec {
    Compress(Compress),
    Decompress(Decompress),
    Detect(Vec<u8>),
    BrotliEncode(Box<BrotliEncoderStateStruct<StandardAlloc>>),
    BrotliDecode(Box<BrotliState<StandardAlloc, StandardAlloc, StandardAlloc>>),
}

struct Engine {
    codec: Codec,
    ended: bool,
    gzip: bool,
    member_ended: bool,
    window: u8,
    reject_garbage: bool,
}

pub struct Handle(Arc<Mutex<Engine>>);

/// Codec settings shared by streams and one-shot calls. `params` holds Brotli
/// `[parameter, value]` pairs flattened into one list.
struct Settings {
    mode: u32,
    level: u32,
    window: u32,
    reject_garbage: bool,
    params: Vec<u32>,
}

const BROTLI_DECODE: u32 = 8;
const BROTLI_ENCODE: u32 = 9;
const BROTLI_OPERATION_FLUSH: u32 = 1;
const BROTLI_OPERATION_FINISH: u32 = 2;

/// Error messages the JavaScript layer maps to Node's error codes.
const TRAILING_JUNK: &str = "Trailing junk found after the end of the compressed stream";
const UNEXPECTED_END: &str = "Unexpected end of compressed stream";

fn decoder(mode: u32, bits: u8) -> Decompress {
    match mode {
        4 => Decompress::new_gzip(bits),
        6 => Decompress::new_with_window_bits(false, bits),
        _ => Decompress::new_with_window_bits(true, bits),
    }
}

fn brotli_encoder(params: &[u32]) -> std::result::Result<Codec, String> {
    let mut encoder = BrotliEncoderStateStruct::new(StandardAlloc::default());

    for pair in params.chunks(2) {
        let [parameter, value] = pair else {
            return Err("Invalid Brotli parameter list".into());
        };
        let parameter = match parameter {
            0 => BrotliEncoderParameter::BROTLI_PARAM_MODE,
            1 => BrotliEncoderParameter::BROTLI_PARAM_QUALITY,
            2 => BrotliEncoderParameter::BROTLI_PARAM_LGWIN,
            3 => BrotliEncoderParameter::BROTLI_PARAM_LGBLOCK,
            4 => BrotliEncoderParameter::BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING,
            5 => BrotliEncoderParameter::BROTLI_PARAM_SIZE_HINT,
            6 => BrotliEncoderParameter::BROTLI_PARAM_LARGE_WINDOW,
            // The Rust encoder has no setters for the distance parameters. Write them the
            // way the C encoder's BrotliEncoderSetParameter() does.
            7 => {
                encoder.params.dist.distance_postfix_bits = *value;
                continue;
            }
            8 => {
                encoder.params.dist.num_direct_distance_codes = *value;
                continue;
            }
            _ => return Err("Invalid Brotli parameter".into()),
        };

        if !encoder.set_parameter(parameter, *value) {
            return Err("Initialization failed".into());
        }
    }

    Ok(Codec::BrotliEncode(Box::new(encoder)))
}

fn brotli_decoder(params: &[u32]) -> std::result::Result<Codec, String> {
    let mut state = BrotliState::new(
        StandardAlloc::default(),
        StandardAlloc::default(),
        StandardAlloc::default(),
    );

    // Like the C decoder, large windows are rejected unless requested.
    state.large_window = false;

    for pair in params.chunks(2) {
        match pair {
            // BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION only tunes memory use.
            [0, _] => {}
            [1, value] => state.large_window = *value != 0,
            _ => return Err("Invalid Brotli parameter".into()),
        }
    }

    Ok(Codec::BrotliDecode(Box::new(state)))
}

fn engine(settings: &Settings) -> std::result::Result<Engine, String> {
    let Settings {
        mode,
        level,
        window,
        reject_garbage,
        ref params,
    } = *settings;
    let brotli = mode == BROTLI_DECODE || mode == BROTLI_ENCODE;

    if !brotli && (level > 9 || !(8..=15).contains(&window)) {
        return Err("Invalid compression options".into());
    }
    let bits = window.clamp(9, 15) as u8;
    let codec = match mode {
        1 => Codec::Compress(Compress::new_with_window_bits(
            Compression::new(level),
            true,
            bits,
        )),
        3 => Codec::Compress(Compress::new_gzip(Compression::new(level), bits)),
        5 => Codec::Compress(Compress::new_with_window_bits(
            Compression::new(level),
            false,
            bits,
        )),
        2 | 4 | 6 => Codec::Decompress(decoder(mode, bits)),
        7 => Codec::Detect(Vec::new()),
        BROTLI_DECODE => brotli_decoder(params)?,
        BROTLI_ENCODE => brotli_encoder(params)?,
        _ => return Err("Unknown compression mode".into()),
    };
    Ok(Engine {
        codec,
        ended: false,
        gzip: mode == 4,
        member_ended: false,
        window: bits,
        reject_garbage,
    })
}

fn append(output: &mut Vec<u8>, produced: &[u8], limit: usize) -> std::result::Result<(), String> {
    if produced.len() > limit.saturating_sub(output.len()) {
        return Err("Compression output exceeds maxOutputLength".into());
    }
    output
        .try_reserve(produced.len())
        .map_err(|e| e.to_string())?;
    output.extend_from_slice(produced);
    Ok(())
}

fn brotli_encode(
    encoder: &mut BrotliEncoderStateStruct<StandardAlloc>,
    input: &[u8],
    flush: u32,
    limit: usize,
) -> std::result::Result<(Vec<u8>, bool), String> {
    let operation = match flush {
        0 => BrotliEncoderOperation::BROTLI_OPERATION_PROCESS,
        BROTLI_OPERATION_FLUSH => BrotliEncoderOperation::BROTLI_OPERATION_FLUSH,
        BROTLI_OPERATION_FINISH => BrotliEncoderOperation::BROTLI_OPERATION_FINISH,
        _ => return Err("Unsupported compression flush".into()),
    };
    let mut output = Vec::new();
    let mut block = [0u8; BLOCK];
    let mut available_in = input.len();
    let mut input_offset = 0;

    loop {
        let mut available_out = block.len();
        let mut output_offset = 0;
        let succeeded = encoder.compress_stream(
            operation,
            &mut available_in,
            input,
            &mut input_offset,
            &mut available_out,
            &mut block,
            &mut output_offset,
            &mut None,
            &mut |_, _, _, _| (),
        );

        if !succeeded {
            return Err("Compression failed".into());
        }

        append(&mut output, &block[..output_offset], limit)?;

        if available_in == 0 && !encoder.has_more_output() {
            let finished = encoder.is_finished();

            if operation != BrotliEncoderOperation::BROTLI_OPERATION_FINISH || finished {
                return Ok((output, finished));
            }
        }
    }
}

impl Engine {
    fn brotli_decode(
        &mut self,
        input: &[u8],
        flush: u32,
        limit: usize,
    ) -> std::result::Result<Bytes, String> {
        let Codec::BrotliDecode(state) = &mut self.codec else {
            unreachable!("brotli_decode requires a Brotli decoder");
        };
        let mut output = Vec::new();
        let mut block = [0u8; BLOCK];
        let mut available_in = input.len();
        let mut input_offset = 0;
        let mut total_out = 0;

        loop {
            let mut available_out = block.len();
            let mut output_offset = 0;
            let result = BrotliDecompressStream(
                &mut available_in,
                &mut input_offset,
                input,
                &mut available_out,
                &mut output_offset,
                &mut block,
                &mut total_out,
                state,
            );

            append(&mut output, &block[..output_offset], limit)?;

            match result {
                BrotliResult::NeedsMoreOutput => {}
                BrotliResult::ResultSuccess => {
                    self.ended = true;

                    if self.reject_garbage && available_in != 0 {
                        return Err(TRAILING_JUNK.into());
                    }

                    return Ok(Bytes(output));
                }
                BrotliResult::NeedsMoreInput => {
                    if flush == BROTLI_OPERATION_FINISH {
                        return Err(UNEXPECTED_END.into());
                    }

                    return Ok(Bytes(output));
                }
                BrotliResult::ResultFailure => {
                    return Err(format!(
                        "Brotli decoding failed: {}",
                        state.error_code as i32
                    ));
                }
            }
        }
    }

    fn process(
        &mut self,
        input: &[u8],
        flush: u32,
        limit: usize,
    ) -> std::result::Result<Bytes, String> {
        if self.ended {
            if self.reject_garbage && !input.is_empty() {
                return Err(TRAILING_JUNK.into());
            }
            return Ok(Bytes(Vec::new()));
        }
        if let Codec::BrotliEncode(encoder) = &mut self.codec {
            let (output, finished) = brotli_encode(encoder, input, flush, limit)?;
            self.ended = finished;
            return Ok(Bytes(output));
        }
        if matches!(self.codec, Codec::BrotliDecode(_)) {
            return self.brotli_decode(input, flush, limit);
        }
        if self.member_ended {
            if input.is_empty() {
                return Ok(Bytes(Vec::new()));
            }
            if self.reject_garbage {
                return Err(TRAILING_JUNK.into());
            }
            // zlib treats a zero byte after a gzip member as trailing padding.
            if input[0] == 0 {
                self.ended = true;
                return Ok(Bytes(Vec::new()));
            }
            self.codec = Codec::Decompress(decoder(4, self.window));
            self.member_ended = false;
        }
        // Unzip accepts gzip or zlib, including a header split across writes.
        let joined;
        let input = if let Codec::Detect(prefix) = &mut self.codec {
            prefix.extend_from_slice(input);
            if prefix.len() < 2 && flush != 4 {
                return Ok(Bytes(Vec::new()));
            }
            let mode = if prefix.starts_with(&[0x1f, 0x8b]) {
                4
            } else {
                2
            };
            joined = std::mem::take(prefix);
            self.codec = Codec::Decompress(decoder(mode, self.window));
            self.gzip = mode == 4;
            joined.as_slice()
        } else {
            input
        };
        let mut output = Vec::new();
        let mut offset = 0;
        let mut block = [0u8; BLOCK];
        loop {
            let (status, consumed, produced) = match &mut self.codec {
                Codec::Compress(codec) => {
                    let flush = match flush {
                        0 => FlushCompress::None,
                        1 => FlushCompress::Partial,
                        2 => FlushCompress::Sync,
                        3 => FlushCompress::Full,
                        4 => FlushCompress::Finish,
                        _ => return Err("Unsupported compression flush".into()),
                    };
                    let (before_in, before_out) = (codec.total_in(), codec.total_out());
                    let status = codec
                        .compress(&input[offset..], &mut block, flush)
                        .map_err(|e| e.to_string())?;
                    (
                        status,
                        codec.total_in() - before_in,
                        codec.total_out() - before_out,
                    )
                }
                Codec::Decompress(codec) => {
                    // Drain in bounded chunks, then require StreamEnd on a finishing call.
                    // This avoids requiring the complete output to fit in a Finish buffer.
                    let mode = match flush {
                        0 => FlushDecompress::None,
                        1..=4 => FlushDecompress::Sync,
                        _ => return Err("Unsupported decompression flush".into()),
                    };
                    let (before_in, before_out) = (codec.total_in(), codec.total_out());
                    let status = codec
                        .decompress(&input[offset..], &mut block, mode)
                        .map_err(|error| {
                            // Node reports zlib's own message, such as "incorrect header check".
                            error
                                .message()
                                .map_or_else(|| error.to_string(), str::to_owned)
                        })?;
                    (
                        status,
                        codec.total_in() - before_in,
                        codec.total_out() - before_out,
                    )
                }
                Codec::Detect(_) | Codec::BrotliEncode(_) | Codec::BrotliDecode(_) => {
                    unreachable!("handled before the flate2 loop")
                }
            };
            let produced = produced as usize;
            offset += consumed as usize;
            append(&mut output, &block[..produced], limit)?;
            if status == Status::StreamEnd {
                let trailing = offset < input.len();
                if self.reject_garbage && trailing {
                    return Err(TRAILING_JUNK.into());
                }
                if self.gzip {
                    self.member_ended = true;
                    if trailing {
                        if input[offset] == 0 {
                            self.ended = true;
                        } else {
                            self.codec = Codec::Decompress(decoder(4, self.window));
                            self.member_ended = false;
                            continue;
                        }
                    }
                } else {
                    self.ended = true;
                }
                break;
            }
            if consumed == 0 && produced == 0 {
                if flush == 4 {
                    return Err(UNEXPECTED_END.into());
                }
                if offset != input.len() {
                    return Err("Compression made no progress".into());
                }
                break;
            }
            if flush != 4 && offset == input.len() && produced < block.len() {
                break;
            }
        }
        Ok(Bytes(output))
    }
}

#[op]
fn zlib_create<'js>(
    ctx: Ctx<'js>,
    mode: u32,
    level: u32,
    window: u32,
    reject_garbage: bool,
    params: Vec<u32>,
) -> Result<NativeObject<'js, Handle>> {
    let settings = Settings {
        mode,
        level,
        window,
        reject_garbage,
        params,
    };
    let engine = engine(&settings).map_err(Error::message)?;
    NativeObject::new(ctx, Handle(Arc::new(Mutex::new(engine))))
}

#[op]
fn zlib_process<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, Handle>,
    input: Bytes,
    flush: u32,
    limit: u32,
) -> Result<Promise<'js>> {
    let engine = handle.borrow()?.0.clone();
    let jobs = state::with_state(ctx, |state| Ok(state.get::<Jobs>()?.0.clone()))?;
    ops::spawn(ctx, async move {
        let permit = jobs.acquire_owned().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            engine
                .lock()
                .map_err(|_| "Compression context poisoned".to_owned())?
                .process(&input.0, flush, limit as usize)
        })
        .await
        .map_err(|e| e.to_string())?
    })
}

fn one_shot(
    settings: &Settings,
    input: Bytes,
    flush: u32,
    limit: u32,
) -> std::result::Result<Bytes, String> {
    engine(settings)?.process(&input.0, flush, limit as usize)
}

#[op]
#[allow(
    clippy::too_many_arguments,
    reason = "mirrors the zlib_create settings"
)]
fn zlib_sync(
    mode: u32,
    input: Bytes,
    level: u32,
    window: u32,
    reject_garbage: bool,
    params: Vec<u32>,
    flush: u32,
    limit: u32,
) -> Result<Bytes> {
    let settings = Settings {
        mode,
        level,
        window,
        reject_garbage,
        params,
    };
    one_shot(&settings, input, flush, limit).map_err(Error::message)
}

#[op]
#[allow(
    clippy::too_many_arguments,
    reason = "mirrors the zlib_create settings"
)]
fn zlib_async<'js>(
    ctx: Ctx<'js>,
    mode: u32,
    input: Bytes,
    level: u32,
    window: u32,
    reject_garbage: bool,
    params: Vec<u32>,
    flush: u32,
    limit: u32,
) -> Result<Promise<'js>> {
    let settings = Settings {
        mode,
        level,
        window,
        reject_garbage,
        params,
    };
    let jobs = state::with_state(ctx, |state| Ok(state.get::<Jobs>()?.0.clone()))?;
    ops::spawn(ctx, async move {
        let permit = jobs.acquire_owned().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            one_shot(&settings, input, flush, limit)
        })
        .await
        .map_err(|e| e.to_string())?
    })
}

/// CRC-32 of `input`, continuing from a previous checksum like zlib's crc32().
#[op]
fn native_crc32(input: Bytes, value: u32) -> u32 {
    let mut checksum = crc32fast::Hasher::new_with_initial(value);

    checksum.update(&input.0);
    checksum.finalize()
}

extension! {
    name = "node-zlib",
    dependencies = ["node", "node-stream", "encoding"],
    state = initialize,
    ops = [zlib_create, zlib_process, zlib_sync, zlib_async, native_crc32],
    modules = { node { "zlib" => ts("zlib/mod.ts"), } },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(mode: u32) -> Settings {
        Settings {
            mode,
            level: 6,
            window: 15,
            reject_garbage: false,
            params: Vec::new(),
        }
    }

    #[test]
    fn raw_sync_flush_and_context_takeover() {
        let mut encoder = engine(&settings(5)).unwrap();
        let mut decoder = engine(&settings(6)).unwrap();
        for message in [b"hello hello hello".as_slice(), b"hello again".as_slice()] {
            let mut encoded = encoder.process(message, 0, 1024).unwrap().0;
            encoded.extend(encoder.process(&[], 2, 1024).unwrap().0);
            assert!(encoded.ends_with(&[0, 0, 255, 255]));
            assert_eq!(decoder.process(&encoded, 2, 1024).unwrap().0, message);
        }
    }

    #[test]
    fn all_wrappers_and_limits() {
        let data = vec![42; 1024 * 1024];
        for (encoder, decoder, finish) in [
            (1, 2, 4),
            (3, 4, 4),
            (5, 6, 4),
            (3, 7, 4),
            (1, 7, 4),
            (BROTLI_ENCODE, BROTLI_DECODE, BROTLI_OPERATION_FINISH),
        ] {
            let encoded =
                one_shot(&settings(encoder), Bytes(data.clone()), finish, 2_000_000).unwrap();
            let decoded = one_shot(
                &settings(decoder),
                Bytes(encoded.0.clone()),
                finish,
                2_000_000,
            )
            .unwrap();
            assert_eq!(decoded.0, data);
            assert!(one_shot(&settings(decoder), encoded, finish, 100).is_err());
        }
    }

    #[test]
    fn brotli_streams_flush_and_report_truncation() {
        let mut encoder = engine(&settings(BROTLI_ENCODE)).unwrap();
        let mut decoder = engine(&settings(BROTLI_DECODE)).unwrap();
        let mut encoded = encoder.process(b"hello ", 0, 1024).unwrap().0;
        encoded.extend(
            encoder
                .process(&[], BROTLI_OPERATION_FLUSH, 1024)
                .unwrap()
                .0,
        );
        assert_eq!(decoder.process(&encoded, 0, 1024).unwrap().0, b"hello ");

        let tail = encoder
            .process(b"world", BROTLI_OPERATION_FINISH, 1024)
            .unwrap()
            .0;
        assert_eq!(
            decoder
                .process(&tail, BROTLI_OPERATION_FINISH, 1024)
                .unwrap()
                .0,
            b"world"
        );

        let mut truncated = engine(&settings(BROTLI_DECODE)).unwrap();
        let error = truncated.process(&tail[..1], BROTLI_OPERATION_FINISH, 1024);
        assert_eq!(error.err().as_deref(), Some(UNEXPECTED_END));
    }

    #[test]
    fn garbage_after_the_end_is_rejected_on_request() {
        for (encoder, decoder, finish) in [
            (1, 2, 4),
            (3, 4, 4),
            (5, 6, 4),
            (BROTLI_ENCODE, BROTLI_DECODE, BROTLI_OPERATION_FINISH),
        ] {
            let mut encoded = one_shot(&settings(encoder), Bytes(b"a".to_vec()), finish, 64)
                .unwrap()
                .0;
            encoded.push(0);

            let lenient = one_shot(&settings(decoder), Bytes(encoded.clone()), finish, 64);
            assert_eq!(lenient.unwrap().0, b"a");

            let strict = Settings {
                reject_garbage: true,
                ..settings(decoder)
            };
            let error = one_shot(&strict, Bytes(encoded), finish, 64);
            assert_eq!(error.err().as_deref(), Some(TRAILING_JUNK));
        }
    }
}
