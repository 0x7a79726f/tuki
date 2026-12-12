# tuki-node

Selected Node.js compatibility APIs and process configuration.

## API

The `Buffer` and `process` globals; `node:buffer`, `node:process`, `node:module`, `node:path` (including `node:path/posix` and `node:path/win32`), and `node:util`. The crate also contains the separate `node-crypto` extension for `node:crypto`.

## Integration

Runtime extension name: `node`. Required extensions: [`encoding`](../encoding).

Included by the standard runtime through its `node` Cargo feature. Embedders using the minimal core builder must register `tuki_node::init()` and all required dependencies (including transitive ones).

Buffer and process are installed as lazy globals and share identity with their module exports. The embedder supplies `ProcessConfig`; the environment is per runtime. `process.nextTick()` and exit requests delegate to core scheduling and termination.

The `node-crypto` descriptor, registered using `tuki_node::crypto::init()`, requires `crypto`, `encoding` and `node`. The standard runtime installs it when both `crypto` and `node` features are enabled. It reuses native operations from [`tuki-crypto`](../crypto).

The path API is lexical and independent of filesystem access. The standard operations use Node 24's implementation; `matchesGlob` supports ordinary wildcards, globstar, character classes and comma-separated brace alternatives, but not extglobs or numeric/alphabetic brace ranges. The explicit POSIX and Windows variants are available on every host.

These modules implement subsets of Node's APIs. Tuki reports its own version, not a Node or V8 version.

See [runtime extensions](../../docs/extensions.md), and [Node compatibility](../../docs/node-compat.md).
