# tuki-fs

A subset of Node's filesystem API.

## API

`node:fs` provides `readFile`, `writeFile`, `readFileSync` and `writeFileSync`. `node:fs/promises` provides promise-based file reads and writes.

## Integration

Runtime extension name: `fs`. Required extensions: [`node`](../node), [`encoding`](../encoding).

Included by the standard runtime through its `fs` Cargo feature. Embedders using the minimal core builder must register `tuki_fs::init()` and all required dependencies (including transitive ones).

Synchronous operations use Rust filesystem access; asynchronous operations use Tokio. The TypeScript wrappers handle callback dispatch, Buffer results and encoding conversion. This is not the complete Node filesystem API and does not provide filesystem permission isolation.

See [runtime extensions](../../docs/extensions.md).
