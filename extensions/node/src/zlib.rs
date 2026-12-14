//! Stateful compression with flate2's zlib-rs backend.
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
}

struct Engine {
    codec: Codec,
    ended: bool,
    gzip: bool,
    member_ended: bool,
    window: u8,
}

pub struct Handle(Arc<Mutex<Engine>>);

fn decoder(mode: u32, bits: u8) -> Decompress {
    match mode {
        4 => Decompress::new_gzip(bits),
        6 => Decompress::new_with_window_bits(false, bits),
        _ => Decompress::new_with_window_bits(true, bits),
    }
}

fn engine(mode: u32, level: u32, window: u32) -> std::result::Result<Engine, String> {
    if level > 9 || !(8..=15).contains(&window) {
        return Err("Invalid compression options".into());
    }
    let bits = window.max(9) as u8;
    let level = Compression::new(level);
    let codec = match mode {
        1 => Codec::Compress(Compress::new_with_window_bits(level, true, bits)),
        3 => Codec::Compress(Compress::new_gzip(level, bits)),
        5 => Codec::Compress(Compress::new_with_window_bits(level, false, bits)),
        2 | 4 | 6 => Codec::Decompress(decoder(mode, bits)),
        7 => Codec::Detect(Vec::new()),
        _ => return Err("Unknown compression mode".into()),
    };
    Ok(Engine {
        codec,
        ended: false,
        gzip: mode == 4,
        member_ended: false,
        window: bits,
    })
}

impl Engine {
    fn process(
        &mut self,
        input: &[u8],
        flush: u32,
        limit: usize,
    ) -> std::result::Result<Bytes, String> {
        if self.ended {
            return Ok(Bytes(Vec::new()));
        }
        if self.member_ended {
            if input.is_empty() {
                return Ok(Bytes(Vec::new()));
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
                        .map_err(|e| e.to_string())?;
                    (
                        status,
                        codec.total_in() - before_in,
                        codec.total_out() - before_out,
                    )
                }
                Codec::Detect(_) => unreachable!(),
            };
            let produced = produced as usize;
            offset += consumed as usize;
            if produced > limit.saturating_sub(output.len()) {
                return Err("Compression output exceeds maxOutputLength".into());
            }
            output.try_reserve(produced).map_err(|e| e.to_string())?;
            output.extend_from_slice(&block[..produced]);
            if status == Status::StreamEnd {
                if self.gzip {
                    self.member_ended = true;
                    if offset < input.len() {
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
                    return Err("Unexpected end of compressed stream".into());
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
) -> Result<NativeObject<'js, Handle>> {
    let engine = engine(mode, level, window).map_err(Error::message)?;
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
    mode: u32,
    input: Bytes,
    level: u32,
    window: u32,
    flush: u32,
    limit: u32,
) -> std::result::Result<Bytes, String> {
    engine(mode, level, window)?.process(&input.0, flush, limit as usize)
}

#[op]
fn zlib_sync(
    mode: u32,
    input: Bytes,
    level: u32,
    window: u32,
    flush: u32,
    limit: u32,
) -> Result<Bytes> {
    one_shot(mode, input, level, window, flush, limit).map_err(Error::message)
}

#[op]
fn zlib_async<'js>(
    ctx: Ctx<'js>,
    mode: u32,
    input: Bytes,
    level: u32,
    window: u32,
    flush: u32,
    limit: u32,
) -> Result<Promise<'js>> {
    let jobs = state::with_state(ctx, |state| Ok(state.get::<Jobs>()?.0.clone()))?;
    ops::spawn(ctx, async move {
        let permit = jobs.acquire_owned().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            one_shot(mode, input, level, window, flush, limit)
        })
        .await
        .map_err(|e| e.to_string())?
    })
}

extension! {
    name = "node-zlib",
    dependencies = ["node", "node-stream", "encoding"],
    state = initialize,
    ops = [zlib_create, zlib_process, zlib_sync, zlib_async],
    modules = { node { "zlib" => ts("zlib/mod.ts"), } },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_sync_flush_and_context_takeover() {
        let mut encoder = engine(5, 6, 15).unwrap();
        let mut decoder = engine(6, 6, 15).unwrap();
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
        for (encoder, decoder) in [(1, 2), (3, 4), (5, 6), (3, 7), (1, 7)] {
            let encoded = one_shot(encoder, Bytes(data.clone()), 6, 15, 4, 2_000_000).unwrap();
            let decoded = one_shot(decoder, Bytes(encoded.0.clone()), 6, 15, 4, 2_000_000).unwrap();
            assert_eq!(decoded.0, data);
            assert!(one_shot(decoder, encoded, 6, 15, 4, 100).is_err());
        }
    }
}
