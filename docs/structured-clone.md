# Structured cloning

`structuredClone(value, options)` returns a deep copy of a JavaScript value. It follows the
[HTML structured serialization](https://html.spec.whatwg.org/multipage/structured-data.html)
algorithms, which browsers and Node also use for `postMessage()`. The copy keeps cycles and
shared references, so an object reachable twice in the input is one object in the output.

```js
const original = { name: 'tuki', when: new Date(), tags: new Set(['a']) };
original.self = original;

const copy = structuredClone(original);

copy.self === copy; // true
copy.when instanceof Date; // true
```

The `structured-clone` extension (`tuki-structured-clone`, in `extensions/structured-clone`)
defines the global. The standard runtime installs it, and minimal runtimes do not have it.

## Installing

The `structured-clone` Cargo feature of `tuki-runtime` is part of `standard`. The extension
depends on `webidl`, which converts the options argument, so embedders that select
extensions themselves must add both:

```rust
let runtime = tuki_core::Tuki::builder()
    .extension(tuki_webidl::init())
    .extension(tuki_structured_clone::init())
    .build()?;
```

## Supported values

- Primitives: `undefined`, `null`, booleans, numbers, BigInts, and strings. Symbols throw.
- `Boolean`, `Number`, `BigInt`, and `String` wrapper objects.
- `Date` and `RegExp`. A `RegExp` copy has `lastIndex` 0.
- `Array`, including holes and extra non-index properties.
- Ordinary objects. Only enumerable own string-keyed properties are copied, and the copy is
  a plain object: prototypes, getters, and class identity are not kept.
- `Map` and `Set`, with keys and values cloned.
- `Error` and its native subclasses. The copy has the same constructor when `name` is one of
  `Error`, `EvalError`, `RangeError`, `ReferenceError`, `SyntaxError`, `TypeError`, or
  `URIError`, and is an `Error` otherwise. Own `message` and `cause` data properties are
  copied. `stack` is not.
- `DOMException` and `QuotaExceededError`, including `name`, `message`, and `quota`.
- `ArrayBuffer`, including resizable buffers, and `SharedArrayBuffer`, including growable
  buffers. A cloned `SharedArrayBuffer` shares memory with the original.
- Typed arrays and `DataView`. A view and its buffer keep their relationship: two views of
  one buffer become two views of one copied buffer.

Anything else throws a `DataCloneError` `DOMException`. That includes functions, symbols,
`WeakMap`, `WeakSet`, `WeakRef`, `Promise`, `Proxy`, and module namespace objects.

Properties are read in the order the specification gives, through ordinary `[[Get]]`, so
getters run and their exceptions propagate. Serialization uses internal slots rather than
globals or prototype methods, so replacing `Map.prototype.forEach` or deleting the
`DOMException` global does not change the result.

## Transferring buffers

The `transfer` option moves `ArrayBuffer` objects instead of copying them. The original
buffers are detached and the clone takes over their memory without a copy:

```js
const buffer = new ArrayBuffer(1024 * 1024);
const copy = structuredClone(buffer, { transfer: [buffer] });

buffer.byteLength; // 0, detached
copy.byteLength; // 1048576
```

The call throws a `DataCloneError` without detaching anything when the list contains the
same buffer twice, a `SharedArrayBuffer`, a detached buffer, or a value that is not an
`ArrayBuffer`. If serialization fails, for example because a getter throws, no buffer is
detached either.

## Differences from Node

Node 24 differs from the specification in a few observable ways, and Tuki follows the
specification:

- Node's global is enumerable, has `length` 2, and is a constructor. Tuki's is a
  non-enumerable method with `length` 1.
- Node does not read `name` through getters when cloning errors.
- Node does not throw when a getter detaches a buffer listed in `transfer` during
  serialization.

## Limitations

Tuki's own Web API classes, such as `TextEncoder` and `CryptoKey`, are written in JavaScript
and clone as ordinary objects, as Node's JavaScript classes do. A cloned `CryptoKey` is not
a usable key.

There are no workers, `MessagePort`, or `postMessage()`. Error stacks are not copied. The
serialized form is an in-memory record for one runtime, not a storage format.

## Reuse from Rust

The algorithms live in core as `tuki_core::structured_data`, so a future message channel can
use them without depending on the extension. The extension only converts arguments and
calls them:

```rust
use tuki_core::structured_data::{deserialize_with_transfer, serialize_with_transfer};

let serialized = serialize_with_transfer(&value, &transfer)?;
let copy = deserialize_with_transfer(serialized)?;
```

`serialize_with_transfer` returns a `SerializedTransfer`: the byte record, the data of the
transferred buffers, and the shared buffers it refers to. It is tied to its runtime's
lifetime, so it cannot yet cross threads. The implementation adapts Ladybird's LibWeb
`structured_serialize` module at revision `6a723286c2e4fe07ae6b2029812530e47e8799e7`,
under its BSD-2-Clause license, without linking LibWeb.

## Testing

```sh
pnpm test:runtime --filter structured-clone
pnpm test:wpt --filter structured-clone
cargo test -p tuki-runtime --test structured_clone
```

Conformance tests are in `tests/web/structured-clone`. Files without a `META` comment also
run under Node. The WPT suite runs the upstream `structured-clone.any.js` battery. Its
expected failures need `Blob`, `File`, `MessageChannel`, `OffscreenCanvas`, `Response`,
`ReadableStream`, or `WebAssembly.Memory`, which Tuki does not provide.

See [the measurements](structured-clone-benchmarks.md) for size, startup, and throughput.
