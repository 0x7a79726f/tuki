# node:zlib

Native compression backed by flate2 with the existing pure Rust zlib-rs backend,
and by the pure Rust brotli crate for Brotli. Supports Deflate, Inflate,
DeflateRaw, InflateRaw, Gzip, Gunzip, Unzip, BrotliCompress and BrotliDecompress,
including constructors, create* factories, synchronous one-shot methods and
callback-based one-shot methods. Unzip recognizes gzip and zlib headers.

Streams share Node Transform and keep native codec state between writes and
flushes. Z_SYNC_FLUSH and reset support WebSocket permessage-deflate context
takeover and no-context-takeover. Async compression uses Tokio blocking jobs
with four concurrent jobs per runtime. No new native C dependency is needed.

Each native operation has a default 64 MiB output bound, configurable through
maxOutputLength (the bound is per operation on streams, not per lifetime).
Stream output is buffered per operation before pushing to the readable side.
The chunkSize option is validated but does not yet control emitted chunk sizes.
Reset replaces the codec; use it after a completed flush, not during a write.
Decompressors honor rejectGarbageAfterEnd. Brotli decode errors are mapped to
Node's ERR__ERROR_* codes, and crc32 uses crc32fast. Exact bytesWritten
accounting for trailing bytes, dictionaries, non-default strategy and memLevel,
params(), Z_BLOCK, info, Zstandard and exact Node lifecycle parity remain
unimplemented. Unsupported options are
rejected rather than silently substituting a different codec.
