# Encoding and binary data

## Web APIs

`TextEncoder`, `TextDecoder`, `atob`, and `btoa` are globals. Their properties are
writable, configurable, and non-enumerable.

```js
const bytes = new TextEncoder().encode('Hello 💩');
const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

const destination = new Uint8Array(16);
const { read, written } = new TextEncoder().encodeInto(text, destination);
```

`TextEncoder` always produces UTF-8. Lone UTF-16 surrogates become U+FFFD.
`encodeInto` writes directly into the supplied Uint8Array view, never splits an
encoded scalar, and counts `read` in UTF-16 code units. It also accepts Buffer
and shared Uint8Array destinations.

`TextDecoder` implements WHATWG labels, replacement or fatal decoding, BOM
handling, and incremental decoding with `{ stream: true }`. Each decoder owns
its native state. A final decode flushes incomplete input; a fatal error resets
state for the next call. ArrayBuffers, SharedArrayBuffers, typed arrays, and
DataViews use their actual byte offsets and lengths. Detached Web inputs have
zero bytes; detached encoder destinations have zero capacity.

```js
const decoder = new TextDecoder();
let output = decoder.decode(firstChunk, { stream: true });
output += decoder.decode(secondChunk, { stream: true });
output += decoder.decode();
```

The native decoder uses `encoding_rs`, the only new direct dependency. The
standard library and the existing codecs do not provide the WHATWG legacy
encoding tables or incremental decoder states. JavaScript handles Web IDL
conversion, brands, options, and the public interfaces; private macro-registered
Rust operations handle native codecs. Argument conversion uses the shared
[Web IDL extension](webidl.md), loaded on the first call that converts an argument.

Arguments follow the IDL types. `decode()` accepts `AllowSharedBufferSource`, and
`encodeInto()` takes an `[AllowShared] Uint8Array`. Both reject buffers that are
resizable or growable with a `TypeError`. `TextDecoder` reads `fatal` and then
`ignoreBOM` from its options after converting the label. `encodeInto()` checks its
argument count before converting either argument.

`atob` and `btoa` use binary strings, not UTF-8 text. `btoa` rejects code units
above 255. `atob` accepts ASCII whitespace and omitted padding, while rejecting
URL-safe characters and malformed input. Invalid input throws a
`DOMException` with name `InvalidCharacterError` and code 5. Buffer's permissive
base64 decoder is kept separate from this validation.

The implementation follows the [Encoding Standard](https://encoding.spec.whatwg.org/)
and [HTML base64 algorithms](https://html.spec.whatwg.org/multipage/webappapis.html#atob).
TextEncoderStream and TextDecoderStream are absent because Tuki does not have the
Streams APIs they require.

## Buffer

Import Buffer explicitly; no global Buffer is installed. The public module and
its bare alias share an identity and are loaded on demand.

```js
import { Buffer } from 'node:buffer'; // 'buffer' is an alias

const bytes = Buffer.from('hello', 'utf8');
const shared = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const copied = Buffer.from(bytes);
const part = bytes.subarray(1, 3); // shares memory, as does Buffer.slice()
```

Buffer extends Uint8Array behavior with Node-style construction, allocation,
encodings, byte-length calculation, concatenation, comparison, copying, filling,
searching, writing, JSON/inspection output, byte swapping, and numeric reads and
writes. Numeric operations cover signed/unsigned integers, variable-width
integers up to six bytes, floats, doubles, 64-bit BigInts, and both byte orders.
The `Uint` spelling aliases are included.

Supported encodings are UTF-8, UTF-16LE/UCS-2, Latin-1/binary, ASCII, base64,
base64url, and hex, including Node aliases. UTF-16LE preserves lone surrogates and
ignores an incomplete final byte. Latin-1/ASCII writes truncate UTF-16 code units
to bytes; ASCII reads clear the high bit. Malformed UTF-8 uses replacement
characters. Base64 accepts non-alphabet characters, URL-safe symbols, and missing
padding; hex stops at the first invalid pair. The existing Rust Encoding
implementation is reused for compatible conversions. Raw UTF-16 code-unit
operations stay in JavaScript so conversion through a Rust String cannot destroy
lone surrogates.

The module also exports SlowBuffer, atob, btoa, isAscii, isUtf8, constants,
kMaxLength, kStringMaxLength, INSPECT_MAX_BYTES, and a default export.

## Filesystem data

`readFileSync`, callback `readFile`, and `fs/promises.readFile` return Buffer when
encoding is absent, null, or empty. Specify an encoding to obtain text. Writes
accept strings, Buffer, other typed arrays, and DataView, respecting view bounds.

```js
import { readFile, writeFile } from 'node:fs/promises';

const bytes = await readFile('input.bin');
await writeFile('output.bin', bytes.subarray(4));
const text = await readFile('input.txt', 'utf8');
```

A Rust-owned Vec from a filesystem read is copied once into a new ArrayBuffer.
LibJS keeps every ArrayBuffer's bytes in its own isolated storage region, so it
cannot adopt memory that Rust allocated. Buffer wrapping and shared views do not copy.
Synchronous native operations borrow non-shared bytes only while JavaScript
cannot run. Shared input is copied by JavaScript before Rust borrows it, avoiding
Rust references to concurrently writable shared memory.

Async writes take one owned snapshot at the native boundary: no context-bound
values or pointers enter Tokio tasks. Mutating the source after calling writeFile
therefore does not affect that write. Node retains the source until completion
and can observe such mutations; callers should keep it stable until completion
when writing portable code. The scheduler and operation macros are unchanged.

## Validation and boundaries

The standalone JavaScript suite covers malformed Unicode, legacy labels, invalid
encodings, BOMs, streaming, fatal recovery, coercion, descriptors, detached and
shared buffers, binary filesystem I/O, view offsets, aliasing, overlapping copies,
mutable intrinsics, and independent decoder/runtime state.

The opt-in Node.js differential suites compare thousands of encoding/Buffer
cases and synchronous, callback, and promise filesystem results:

```sh
cargo test --workspace
pnpm test:differential --filter encoding
cargo test --workspace --release
pnpm test:differential --release --filter filesystem
```

Node's ICU decoders differ from WHATWG on some malformed legacy bytes. These are
checked against WHATWG in standalone Web Encoding tests instead of changing TextDecoder
to match ICU. For example, WHATWG Shift_JIS maps byte 0x80 to U+0080, whereas the
Node.js 24.22.1 reference used here reports a decoding error. `x-user-defined` is
supported according to WHATWG even though that Node reference rejects its label.

Compatibility boundaries:

- Buffer allocation is unpooled; allocUnsafe and allocUnsafeSlow return zeroed
  memory. The host allocation limit is 2 GiB minus one byte, and exported maximum
  constants differ from Node's platform-dependent limits. Exact Node error codes,
  wording, deprecation warnings, and custom inspector hooks are not reproduced.
- The module does not implement Blob, File, transcode, resolveObjectURL, or the
  newer Node.js 26 stringLength API. This is not full node:buffer compatibility.
- The existing filesystem subset still uses string paths and does not implement
  descriptors, URL/Buffer paths, AbortSignal, or the full filesystem option set.
- Validation was performed on macOS arm64 with Node.js 24.22.1. Linux and Windows
  execution remain unverified.
