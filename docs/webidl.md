# Web IDL conversions

Web APIs such as `TextDecoder` and `SubtleCrypto` are specified in
[Web IDL](https://webidl.spec.whatwg.org/), a language for describing interfaces. Web IDL
also defines how JavaScript arguments are converted before an API sees them: which
values throw, which coerce, and the order in which getters and `valueOf` run. That order
is observable, so implementations must follow it exactly.

The `webidl` extension (`tuki-webidl`, in `extensions/webidl`) holds these conversions
and the helpers that interface classes use. Web Crypto, Encoding, events, and
`structuredClone()` share it. It has no native operations and installs no globals. There is no IDL parser or binding generator:
each API calls the converters by hand in the order its IDL declares.

## Installing

The standard runtime installs it whenever the `crypto`, `encoding`, `events`, or
`structured-clone` Cargo feature is enabled. Embedders that select extensions themselves must add it next to
those extensions, because they declare it as a dependency:

```rust
let runtime = tuki_core::Tuki::builder()
    .extension(tuki_webidl::init())
    .extension(tuki_crypto::init())
    .build()?;
```

Building one of them without `webidl` fails with
`Missing extension dependency: webidl`.

## Modules

Both modules are private. Userland cannot import them. Another extension can import
them only if it declares `dependencies = ["webidl"]` and the webidl descriptor lists it
in `grants`, which currently names `crypto`, `encoding`, `events`, and `structured-clone`.

| Module                    | Contents                                               | Loaded by                 |
| ------------------------- | ------------------------------------------------------ | ------------------------- |
| `tuki:webidl/interfaces`  | Brand checks, construction guard, argument counts      | Web API bootstrap modules |
| `tuki:webidl/conversions` | Type conversions, dictionaries, sequences, and buffers | First call that converts  |

`tuki:webidl/interfaces` is small because interface modules import it while
bootstrapping. Encoding loads the conversions through
[`tuki:core/lazy`](extensions.md#lazy-built-in-modules) on the first call that converts an
argument, and Web Crypto loads them with its algorithm and random modules. A program that
only calls `crypto.randomUUID()` never compiles them.

## Conversions

Every converter takes the value and a context string used in error messages, and throws
a `TypeError` when the specification says the conversion throws. Converters use only
captured primordials, so they keep working after user code replaces globals or
prototype methods.

```ts
import { requiredArguments } from 'tuki:webidl/interfaces';
import {
    ENFORCE_RANGE,
    createDictionaryConverter,
    toBoolean,
    toDOMString,
    toUnsignedLong,
} from 'tuki:webidl/conversions';

// dictionary ExampleOptions { boolean verbose = false; [EnforceRange] unsigned long limit; };
const toExampleOptions = createDictionaryConverter('ExampleOptions', [
    { key: 'verbose', converter: toBoolean, defaultValue: false },
    {
        key: 'limit',
        converter: (value, context) => toUnsignedLong(value, context, ENFORCE_RANGE),
    },
]);

// undefined run(DOMString name, optional ExampleOptions options = {});
export function run(name: unknown, options: unknown) {
    requiredArguments(arguments.length, 1, "Failed to execute 'run'");

    const runName = toDOMString(name, 'name');
    const runOptions = toExampleOptions(options, 'options');
    // ...
}
```

The supported types are:

- `boolean`, `object`, `DOMString` (with optional `[LegacyNullToEmptyString]`),
  `ByteString`, and `USVString`.
- `byte`, `octet`, `short`, `unsigned short`, `long`, `unsigned long`, `long long`, and
  `unsigned long long`. Pass `ENFORCE_RANGE` or `CLAMP` for `[EnforceRange]` and
  `[Clamp]`. 64-bit results are exact modulo 2^64, then rounded to the nearest Number.
- `float`, `unrestricted float`, `double`, and `unrestricted double`.
- Enumerations with `toEnum`, and nullable types with `nullable(converter)`.
- `sequence<T>` with `toSequence`. It uses the value's own iterator, reads `next` once,
  and does not close the iterator when an item conversion throws.
- `record<K, V>` with `toRecord`. It returns a `Map`, which keeps key order, and reads
  only enumerable own properties. Read the result through primordials.
- Dictionaries with `createDictionaryConverter(name, members, parent)`. Members are read
  inherited members first, then in code unit order. The result has a null prototype.
  Treat it as read-only: omitted dictionaries share one frozen result when no member
  is required. Object default values, such as `[]`, belong in the caller.
- `ArrayBuffer`, `SharedArrayBuffer`, `ArrayBufferView`, typed arrays, `BufferSource`,
  and `AllowSharedBufferSource`. Pass `ALLOW_SHARED` or `ALLOW_RESIZABLE` for
  `[AllowShared]` and `[AllowResizable]`. Without them, shared and resizable or growable
  buffers are rejected. Detached buffers convert, and `bufferSourceView` gives them zero
  bytes.

Union types have no general converter. Callers pick the member type the way the union
algorithm does. `isBufferSource` reports whether a value selects the buffer source
member. `bigint`, `symbol`, callback functions, callback interfaces, promise types, and
interface types are not implemented yet.

## Interface helpers

`tuki:webidl/interfaces` provides:

- `requiredArguments(count, required, context)`, called before converting arguments.
- `illegalConstructor()` and `illegalInvocation(name)`, which create the `TypeError`s.
- `checkBrand(value, isInstance, name)`. Interfaces test their brand with a private
  field, as in `(value) => isObject(value) && #brand in value`.
- `constructInternally(Interface)` and `checkInternalConstruction()` for interfaces that
  have no public constructor. The flag is consumed by the first check.
- `defineInterface(prototype, name, members)`, which makes attributes and operations
  enumerable and defines `@@toStringTag`.

Encoding's hottest methods test their private field directly instead of calling
`checkBrand`, because the extra call showed up in measurements.

## Exceptions

`DOMException` and `QuotaExceededError` stay in core, in `tuki:core/dom-exception`,
because core installs them for every runtime. `QuotaExceededError` derives from
`DOMException` and has `quota` and `requested` attributes, which are `null` unless the
constructor's options set them. Negative values, or a `requested` amount below the
`quota`, throw a `RangeError`.

## Node conversions

Node's argument validation is a separate model with its own error classes and codes,
such as `ERR_INVALID_ARG_TYPE`. It stays in the Node extensions, for example
`tuki:node/errors`, and must not use these converters. Do not mix the two in one API.
