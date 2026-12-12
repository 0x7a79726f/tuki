# Cryptography

The `crypto` extension provides random number generation, message digests, HMAC,
PBKDF2, scrypt, and a Web Crypto subset. The `node-crypto` extension in `tuki-node`
exposes the Node.js `node:crypto` module on top of the same native operations.

```js
const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
]);
const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('data'));
```

```js
import { createHash, scrypt } from 'node:crypto';

createHash('sha256').update('data').digest('hex');
scrypt('password', 'salt', 32, (error, key) => {});
```

Tuki does not use OpenSSL and makes no FIPS claims. Algorithms come from RustCrypto crates.
Randomness comes from the operating system through `getrandom`.

## Architecture

| Crate         | Extension     | Provides                                                         | Depends on                   |
| ------------- | ------------- | ---------------------------------------------------------------- | ---------------------------- |
| `tuki-crypto` | `crypto`      | Native operations, Web Crypto, globals                           | `webidl`                     |
| `tuki-node`   | `node-crypto` | `node:crypto` and `crypto`, Node validation and error formatting | `crypto`, `encoding`, `node` |

Web Crypto does not depend on Node. A runtime built with only `tuki_webidl::init()` and
`tuki_crypto::init()` has `globalThis.crypto` and no `Buffer`, `process`, or `node:crypto`. The `node` extension does
not depend on `crypto` either. `tuki-node` declares `node-crypto` as a second descriptor,
`tuki_node::crypto::init()`, and the standard runtime installs it only when both the `node`
and `crypto` Cargo features are enabled. The `crypto` extension grants `node-crypto` access
to its private modules, of which it uses `tuki:crypto/ops` and `tuki:crypto/interfaces`.
Userland cannot import any of them.

Web IDL conversions come from the shared [`webidl` extension](webidl.md). Web Crypto
declares its dictionaries, such as `HmacImportParams` and `JsonWebKey`, with its
dictionary converter. `JsonWebKey` conversion reads every member of the dictionary,
including the ones HMAC does not use, because the reads are observable.

`tuki:crypto/interfaces` defines the `Crypto`, `SubtleCrypto`, and `CryptoKey` classes and
their internal slots. Node defines the three globals as data properties, so the crypto
bootstrap evaluates this module before user code runs. Everything else loads on first use
through [`tuki:core/lazy`](extensions.md#lazy-built-in-modules):

| Module                    | Contents                                               | Loaded by                   |
| ------------------------- | ------------------------------------------------------ | --------------------------- |
| `tuki:crypto/interfaces`  | Interface objects, internal slots, `randomUUID()`      | Bootstrap                   |
| `tuki:crypto/random`      | `getRandomValues()`                                    | First `getRandomValues()`   |
| `tuki:webidl/conversions` | Web IDL conversions                                    | First use of either below   |
| `tuki:crypto/algorithms`  | Algorithm normalization, HMAC, and argument conversion | First `SubtleCrypto` method |

Each `SubtleCrypto` method loads the algorithms before reading any argument, so the brand
check, argument count check, and dictionary reads happen in the same order on the first
call as on later ones. Synchronous failures still become rejected promises, and
`getRandomValues()` still throws synchronously. An application that only uses
`randomUUID()` or `node:crypto` hashing never compiles the algorithms or Web IDL
conversions. `getRandomValues()` loads only the small random module and Web IDL, which keeps
packages such as nanoid and uuid away from the algorithm code. `node:crypto` stays lazy
until imported, and importing it does not load the Web Crypto algorithms. See
[lazy loading benchmarks](lazy-loading-benchmarks.md).

## Web Crypto

`globalThis.crypto` is an enumerable, configurable accessor whose getter is named
`get crypto`, as in Node. `Crypto`, `SubtleCrypto`, and `CryptoKey` are writable,
non-enumerable, configurable globals. Their constructors throw `TypeError`.

| Member                       | Support                                                        |
| ---------------------------- | -------------------------------------------------------------- |
| `crypto.getRandomValues()`   | Integer typed arrays up to 65,536 bytes                        |
| `crypto.randomUUID()`        | Version 4 UUIDs                                                |
| `subtle.digest()`            | SHA-1, SHA-256, SHA-384, SHA-512                               |
| `subtle.generateKey()`       | HMAC                                                           |
| `subtle.importKey()`         | HMAC with `raw` and `jwk`                                      |
| `subtle.exportKey()`         | HMAC with `raw` and `jwk`                                      |
| `subtle.sign()`, `verify()`  | HMAC                                                           |
| Other `SubtleCrypto` methods | Validate their arguments, then reject with `NotSupportedError` |

Methods check their receiver, argument count, and Web IDL types, and normalize algorithms
as the specification describes. Errors use the specified types: `TypeError` for conversion
failures and `DOMException` with `NotSupportedError`, `SyntaxError`, `DataError`,
`InvalidAccessError`, `OperationError`, or `TypeMismatchError` otherwise.
`getRandomValues()` throws a `QuotaExceededError`, a `DOMException` subclass whose `quota`
and `requested` are `null`, for more than 65,536 bytes. Every `SubtleCrypto` method
returns a rejected promise instead of throwing.

HMAC keys follow the HMAC section of the specification. Generated keys default to the
hash's block size, 512 bits for SHA-1 and SHA-256 and 1024 bits for SHA-384 and SHA-512.
Usages are limited to `sign` and `verify`, deduplicated, and ordered. Empty usages reject
with `SyntaxError`. Non-extractable keys reject `exportKey()` with `InvalidAccessError`.
A key used for an algorithm or usage it does not have rejects with `InvalidAccessError`.
JWK import checks `kty`, `k`, `alg`, `use`, `key_ops`, and `ext`. JWK export orders members
lexicographically. `key.algorithm` and `key.usages` return the same cached objects on each
access. `subtle.verify()` compares signatures in constant time.

Tuki follows the specification where Node is more lenient:

- `getRandomValues()` rejects views of `SharedArrayBuffer` and resizable buffers with
  `TypeError`. Node fills them.
- `importKey()` and `exportKey()` accept only the specified `raw`, `spki`, `pkcs8`, and
  `jwk` formats. Node also accepts `raw-secret`.
- JWK `k` values must be unpadded base64url. Node accepts padding and standard base64.
- `importKey('jwk', bufferSource)` rejects with `TypeError`. Node rejects with `DataError`.
- `key.algorithm` uses Web IDL member order, `{ name, hash, length }`. Node uses
  `{ name, length, hash }`.

DOMException messages are implementation defined and differ from Node's.

## `node:crypto`

`node:crypto` and the bare `crypto` specifier resolve to the same module. Its `webcrypto`
and `subtle` exports are the global objects. Its `getRandomValues` is a separate function
that works without a receiver.

| API                                             | Notes                                               |
| ----------------------------------------------- | --------------------------------------------------- |
| `randomBytes(size[, callback])`                 | Returns a `Buffer`                                  |
| `randomFill(buffer[, offset][, size], cb)`      | Any `ArrayBuffer` or view                           |
| `randomFillSync(buffer[, offset][, size])`      | Any `ArrayBuffer` or view                           |
| `randomInt([min, ]max[, callback])`             | Rejection sampling over a 48-bit range, as in Node  |
| `randomUUID([options])`                         | Version 4 UUIDs                                     |
| `createHash(algorithm[, options])`, `Hash`      | `update()`, `digest()`, and `copy()`                |
| `createHmac(algorithm, key[, options])`, `Hmac` | `update()` and `digest()`                           |
| `getHashes()`                                   | Names of the supported digests                      |
| `timingSafeEqual(a, b)`                         | Constant-time comparison                            |
| `pbkdf2(...)`, `pbkdf2Sync(...)`                | HMAC with any supported digest                      |
| `scrypt(...)`, `scryptSync(...)`                | Node's defaults, option aliases, and `maxmem` check |
| `webcrypto`, `subtle`, `getRandomValues`        | The Web Crypto objects                              |

The supported digests are MD5, SHA-1, SHA-256, SHA-384, and SHA-512. Names are matched
without regard to case and include OpenSSL's aliases that Node accepts, such as
`RSA-SHA256`, `sha-256`, `sha2-256`, and `sha256WithRSAEncryption`. `getHashes()` lists the
25 accepted names.

Validation follows Node 24's JavaScript layer. Argument order, error classes, `code`
values, and messages match Node, including `ERR_INVALID_ARG_TYPE`, `ERR_OUT_OF_RANGE`,
`ERR_CRYPTO_HASH_FINALIZED`, `ERR_CRYPTO_INVALID_DIGEST`,
`ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH`, `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`, and
`ERR_INCOMPATIBLE_OPTION_PAIR`. Errors that Node reports from OpenSSL keep Node's class and
code but omit the OpenSSL error prefix. For example, Tuki reports
`Invalid scrypt params: memory limit exceeded`, and Node reports
`Invalid scrypt params: error:030000AC:digital envelope routines::memory limit exceeded`.

Strings passed to `update()` use their encoding argument. Unknown encodings fall back to
UTF-8, and lone surrogates become U+FFFD, as in Node. `digest()` returns a `Buffer`
unless it is given a known encoding. As in Node, a second `Hmac#digest()` returns an empty
result, and a second `Hash#digest()` throws.

## Asynchronous work

Callback and promise APIs never block the event loop on large inputs.

- Random bytes, digests, and HMAC signatures over 16 KiB or less are computed on the
  JavaScript thread. Their promises and callbacks still settle from the event loop, after
  the calling code returns.
- Larger inputs and every PBKDF2 and scrypt call run on Tokio's blocking pool.
- Each runtime runs at most `min(available_parallelism, 4)` blocking crypto jobs at once.
  Node's libuv pool also defaults to four threads. The limit also bounds the memory held
  by concurrent scrypt calls.

Arguments are copied into Rust-owned buffers before work starts, so later changes to the
source buffers do not affect the result. No JavaScript value crosses into a Tokio task.
Results return as owned bytes and become `Buffer` or `ArrayBuffer` objects on the runtime
thread.

Asynchronous callbacks keep the runtime alive until they run. Cancelling a runtime drops
its pending promises and callbacks. A blocking job that has already started runs to
completion, and its result is discarded. Dropping a runtime does not wait for those jobs.

`randomInt()` with a callback calls it with `process.nextTick()`. Node does the same when
its 6-byte random cache has data, but refills the cache through its thread pool first.
The callback order relative to other asynchronous crypto work can therefore differ.

## Security notes

- Random bytes come from `getrandom`, which uses the operating system CSPRNG. Failures
  throw instead of falling back to a weaker source.
- `timingSafeEqual()` and HMAC verification compare in constant time with `subtle` and
  the `digest` crate's MAC verification.
- Native copies of HMAC keys, `CryptoKey` material, and PBKDF2 and scrypt passwords use
  `zeroize` and are cleared when dropped. Digest and HMAC states, including the keyed HMAC
  state, are cleared on drop through the hash crates' `zeroize` features.
- Secret data that reaches JavaScript cannot be reliably erased. Strings, `Buffer`
  objects, and exported key material live in the LibJS heap until the garbage collector
  reclaims them, and the collector does not clear freed memory. Intermediate copies made
  by user code are outside Tuki's control.
- scrypt parameters are checked against OpenSSL's limits before calling the `scrypt` crate.
  That covers the RFC 7914 bound `N < 2^(16r)`, which the crate does not check, and avoids
  integer overflow in `r * p`. Memory for scrypt and derived keys is reserved with fallible
  allocation, so oversized requests fail instead of aborting the process.
- Built-ins capture intrinsics before user code runs. Replacing `Promise.prototype.then`,
  typed array accessors, or iterator methods does not change their behavior.

These measures do not make Tuki a hardened cryptographic boundary. LibJS is not
designed for side-channel resistance, and JavaScript code in the same runtime can observe
or retain any value passed to these APIs.

## Dependencies

| Crate                      | Use                                            |
| -------------------------- | ---------------------------------------------- |
| `getrandom`                | Operating system randomness                    |
| `md-5`, `sha1`, `sha2`     | Digests                                        |
| `hmac`, `pbkdf2`, `scrypt` | HMAC and key derivation                        |
| `subtle`                   | Constant-time comparison                       |
| `zeroize`                  | Clearing native secret buffers                 |
| `uuid`                     | UUID formatting, without its RNG features      |
| `base64`                   | JWK encoding, the version `tuki-encoding` uses |

The RustCrypto crates share one `digest` version. `uuid` is used only to set version bits
and format text, because `Uuid::new_v4()` panics when the RNG fails.

## Not implemented

- Node streams. `Hash` and `Hmac` have no `Transform` stream methods such as `write()`,
  `end()`, `pipe()`, or `read()`.
- Calling `Hash` or `Hmac` without `new`, which Node deprecates.
- Passing a `KeyObject` or `CryptoKey` to `createHmac()`.
- Extendable-output digests and `outputLength` values other than the digest size.
- SHA-224, SHA-3, BLAKE2, RIPEMD, and other OpenSSL digests.
- Ciphers, RSA, ECDSA, ECDH, Ed25519, X25519, HKDF, AES, key pairs, `KeyObject`,
  `X509Certificate`, `Sign`, `Verify`, `Cipheriv`, Diffie-Hellman, primes, and
  `crypto.constants`.
- Web Crypto `encrypt`, `decrypt`, `deriveBits`, `deriveKey`, `wrapKey`, and `unwrapKey`
  algorithms. These methods validate arguments and reject with `NotSupportedError`.
- `spki` and `pkcs8` key formats.
- `structuredClone()` of `CryptoKey`. Tuki's `CryptoKey` is a JavaScript class, so it clones
  as an ordinary object rather than a usable key. See [structured cloning](structured-clone.md).
- FIPS mode, engines, and secure heap APIs.

## Testing

Standalone tests in `tests/node/crypto` and `tests/web/crypto` cover published
vectors (FIPS 180, RFC 1321, RFC 2202, RFC 4231, RFC 6070, and RFC 7914), validation,
key handling, and modified intrinsics. Rust tests retain extension selection,
cancellation, independent runtimes, module declaration, and native primitive checks.

The differential fixture `tests/differential/fixtures/crypto/main.mjs` compares
deterministic results and errors with Node.js 24.22.1:

```sh
pnpm test:runtime --filter crypto
pnpm test:differential --filter crypto
```

The npm smoke suite runs nanoid's secure generator, uuid, jose HS256 compact signatures,
jose's JWT helpers, and crypto-js under both runtimes. The JWT helpers call
`structuredClone()` on their claims.

See [the milestone measurements](crypto-benchmarks.md) for size, startup, and throughput.
