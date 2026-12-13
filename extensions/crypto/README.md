# tuki-crypto

Native cryptographic operations and a subset of Web Crypto.

## API

`crypto`, `Crypto`, `SubtleCrypto` and `CryptoKey`; secure randomness, supported digests and HMAC. Native operations also supply PBKDF2 and scrypt to the Node compatibility extension.

## Integration

Runtime extension name: `crypto`. Required extensions: [`webidl`](../webidl).

Included by the standard runtime through its `crypto` Cargo feature. Embedders using the minimal core builder must register `tuki_crypto::init()` and all required dependencies (including transitive ones).

RustCrypto implements the algorithms, and `getrandom` supplies OS randomness. The interface shells initialize at bootstrap; random and algorithm modules load on first use. Node-specific validation and exports live in the separate `node-crypto` descriptor in [`tuki-node`](../node). No OpenSSL or FIPS compatibility is claimed.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [cryptography](../../apps/website/content/docs/crypto.mdx).
