# tuki-fs

A subset of Node's filesystem API.

## API

`node:fs` provides synchronous and callback-based file reads, writes, append, access, chmod, copyFile, link, lstat, mkdir, mkdtemp, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, truncate and unlink. `exists` and `existsSync` are also available. `node:fs/promises` and `fs.promises` expose the promise versions (except exists). Both modules have default exports.

`stat` and `lstat` return numeric metadata with `Stats` predicates; `readdir` supports `withFileTypes`, recursive traversal and encodings. The native operations support string and UTF-8 Buffer paths. File URLs, non-UTF-8 paths, BigInt stats, descriptor APIs, streams, watchers, forced reflinks, Windows junctions and recursive rmdir are not implemented. Windows access and metadata are approximate, and rm retries are not implemented.

## Integration

Runtime extension name: `fs`. Required extensions: [`node`](../node), [`encoding`](../encoding).

Included by the standard runtime through its `fs` Cargo feature. Embedders using the minimal core builder must register `tuki_fs::init()` and all required dependencies (including transitive ones).

Synchronous operations use Rust filesystem access; asynchronous operations use Tokio. The TypeScript wrappers handle callback dispatch, Buffer results and encoding conversion. This is not the complete Node filesystem API and does not provide filesystem permission isolation.

See [runtime extensions](../../docs/extensions.md).
