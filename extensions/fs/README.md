# tuki-fs

A subset of Node's filesystem API.

## API

`node:fs` provides synchronous and callback-based file reads, writes, append, access, chmod, copyFile, link, lstat, mkdir, mkdtemp, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, truncate and unlink. `exists` and `existsSync` are also available. `node:fs/promises` and `fs.promises` expose the promise versions (except exists). Both modules have default exports.

`fs.globSync()` returns matching paths, `fs.glob()` delivers them through a callback, and `fs.promises.glob()` returns an async iterator. They support `cwd`, `exclude`, `withFileTypes` and `followSymlinks`. Matching uses the native matcher shared with `path.matchesGlob()`. See [glob APIs](../../apps/website/content/docs/glob.mdx).

Errors follow Node 24. System errors are ordinary `Error` objects with Node's `errno`, `code`, `syscall`, `path` and `dest` properties, and they name the same system call Node reports. For example, `readFileSync()` on a missing file fails in `open`, and `realpathSync()` fails in `lstat` while `realpathSync.native()` and `fs.promises.realpath()` fail in `realpath`. `rm()` on a directory without `recursive` throws a `SystemError` with the code `ERR_FS_EISDIR`. Invalid arguments throw Node's `ERR_INVALID_ARG_TYPE`, `ERR_INVALID_ARG_VALUE` and `ERR_OUT_OF_RANGE` errors.

`stat()` and `lstat()` return `Stats` objects with Node's properties and lazily created dates. `{ bigint: true }` returns BigInt values, but they come from 64-bit floats, so device and inode numbers above 2^53 lose precision. `readdir()` sorts names on Unix like libuv and supports `withFileTypes`, `recursive` and encodings. Each recursive form keeps Node's traversal order. `fs.constants` has Node's platform values. `readFile()`, `writeFile()` and `appendFile()` accept Node's `flag` strings, numeric flags and `mode`.

Paths may be strings, Buffers or Uint8Arrays. URL objects with the `file:` scheme use the shared `node:url` converter. Paths are decoded as UTF-8, so non-UTF-8 paths are not supported. `fs.watch()` and `fs.promises.watch()` use native file notifications. `fs.watchFile()` polls file metadata. See the [Node compatibility reference](../../apps/website/content/docs/node-compat.mdx) for supported options and platform differences. `rm` retries are unsupported. Deprecation warnings, such as the one for `rmdir()` with `recursive`, are not printed. `COPYFILE_FICLONE_FORCE` works only on macOS. Windows junctions are created as directory symbolic links, and Windows access checks and metadata are approximate.

## Integration

Runtime extension name: `fs`. Required extensions: [`node`](../node), [`encoding`](../encoding), `node-url`, and `node-stream`. The standard `fs` feature includes Web URL and Blob/Streams dependencies.

Included by the standard runtime through its `fs` Cargo feature. Embedders using the minimal core builder must register `tuki_fs::init()` and all required dependencies (including transitive ones).

In an executable built by `tuki compile`, paths below the embedded root (`/$tuki`, or `B:\$tuki` on Windows) are served from the runtime's read-only virtual filesystem (`tuki_core::vfs`). Reads, metadata, directory listings, links and read-only descriptors work there. Operations that would change an embedded path fail with `EROFS`. Watching an embedded path fails with `ENOENT`.

Synchronous operations use Rust filesystem access. Asynchronous operations run the same code on Tokio's blocking thread pool. The TypeScript wrappers handle callback dispatch, Buffer results and encoding conversion. This is not the complete Node filesystem API and does not provide filesystem permission isolation.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).

Descriptor APIs use a per-runtime table (IDs >= 3, not OS descriptor numbers), serialize operations on each open file, and release resources on teardown. Standard descriptors can be borrowed for synchronous I/O and output. Asynchronous reads from descriptor 0 use the cancellable `process.stdin` stream. Closing host stdio is rejected. Positional operations preserve the current offset. Vectored operations gather or scatter data through a contiguous buffer. Windows ownership changes are unsupported.

`fs.promises.open()` returns a FileHandle with fd, close, read/write, readv/writev, whole-file methods, stat, sync/datasync, truncate, chmod/chown and utimes. FileHandle operations are queued per handle, and close waits for that queue. Runtime teardown closes any remaining descriptors. Garbage collection does not close them. Error behavior may differ from Node.

`createReadStream()` / `createWriteStream()` and FileHandle stream methods use the same descriptor table. They support start/end ranges (end inclusive), supplied descriptors, encoding, highWaterMark, autoClose, emitClose, write flush, and backpressure through Node Streams. Custom `options.fs` and native zero-copy file streaming are unsupported. Stream lifecycle behavior may differ from Node.
