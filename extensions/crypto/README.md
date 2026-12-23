# tuki-crypto

Native cryptographic operations and a subset of Web Crypto.

## API

The extension provides the global `crypto` object and the `Crypto`, `SubtleCrypto` and `CryptoKey` interfaces. It supports secure randomness, digests, HMAC, AES-GCM, cipher modes, key derivation, symmetric and asymmetric key operations, X.509 parsing and Argon2. Native operations also supply these primitives to the Node compatibility extension.

## Integration

Runtime extension name: `crypto`. Required extensions: [`webidl`](../webidl).

Included by the standard runtime through its `crypto` Cargo feature. Embedders using the minimal core builder must register `tuki_crypto::init()` and all required dependencies (including transitive ones).

RustCrypto implements the algorithms, and `getrandom` supplies OS randomness. The runtime initializes the interfaces at startup and loads random number and algorithm modules on first use. Node-specific validation and exports live in the separate `node-crypto` descriptor in [`tuki-node`](../node). This extension does not use OpenSSL and is not FIPS validated.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [cryptography](../../apps/website/content/docs/crypto.mdx).
