# tuki-node

Selected Node.js compatibility APIs and process configuration.

## API

The `Buffer` and `process` globals; `node:buffer`, `node:process`, `node:module`, `node:os`, `node:path` (including `node:path/posix` and `node:path/win32`), and `node:util`. The crate also contains the separate `node-crypto` extension for `node:crypto`.

## Integration

Runtime extension name: `node`. Required extensions: [`encoding`](../encoding).

Included by the standard runtime through its `node` Cargo feature. Embedders using the minimal core builder must register `tuki_node::init()` and all required dependencies (including transitive ones).

Buffer and process are installed as lazy globals and share identity with their module exports. The embedder supplies `ProcessConfig`; the environment is per runtime. `process.nextTick()` and exit requests delegate to core scheduling and termination.

The `node-crypto` descriptor, registered using `tuki_node::crypto::init()`, requires `crypto`, `encoding` and `node`. The standard runtime installs it when both `crypto` and `node` features are enabled. It reuses native operations from [`tuki-crypto`](../crypto).

`node:os` collects CPU times, memory, network interfaces, account information and other host data only when requested. `cpus()` creates an ordinary array sized using the online logical CPU count, and collects a fresh snapshot on the first element read. Reading only `length` does not collect CPU details. `availableParallelism()` independently uses Rust's affinity-aware system estimate. Lazy indices are observable through property descriptors; a topology change or failed query between allocation and access may leave an index undefined. This intentionally trades exact snapshot-at-call semantics for cheap length queries. Only stable OS identity is cached. `tmpdir()` and `homedir()` respect the per-runtime process environment. Windows load averages are zero, as in Node. Error and OS constant coverage is a subset of Node's platform-specific tables. Apple Silicon CPU frequency is estimated at 2400 MHz if unavailable, as in libuv. Linux ARM model labels and Windows machine/edition names may differ from Node.

The path API is lexical and independent of filesystem access. The standard operations use Node 24's implementation; `matchesGlob` validates arguments in JavaScript and uses a native Rust matcher with a bounded, thread-local last-pattern cache. It supports ordinary wildcards, globstar, character classes and comma-separated brace alternatives, but not extglobs or numeric/alphabetic brace ranges. The explicit POSIX and Windows variants are available on every host.

These modules implement subsets of Node's APIs. Tuki reports its own version, not a Node or V8 version.

See [runtime extensions](../../docs/extensions.md), and [Node compatibility](../../docs/node-compat.md).
