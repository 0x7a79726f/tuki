# WebAssembly

The `wasm` feature provides the global `WebAssembly` API using Ladybird's LibWasm engine. It is enabled in the standard Tuki build.

```js
const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const { instance } = await WebAssembly.instantiate(bytes);
console.log(instance.exports);
```

The extension supports module compilation and validation, instantiation, memory, tables, globals, numeric function signatures (including `i64` as BigInt), multiple return values and JavaScript host functions. JavaScript host functions can call back into WebAssembly.

Tuki also supports direct `.wasm` ES module imports. Compiled modules and shared WebAssembly memory can be passed to workers. WASI Preview 1 is available through `node:wasi`.

## Implementation

Asynchronous compilation validates a snapshot of the input on Tokio's blocking pool. Instantiation and exported functions execute on the owning VM thread. Each runtime has its own WebAssembly store. LibGC traces the JavaScript wrappers and their native handles.

Unshared fixed-length memory buffers reference WebAssembly storage directly. Growing unshared memory detaches the old buffer. Shared memory uses a `SharedArrayBuffer`. Growing shared memory leaves previously returned buffers at their original length.

The CLI's `--jitless` option disables both the LibJS and LibWasm JITs.

## Limitations

Streaming compilation, memory64, resizable WebAssembly buffers, nonnumeric host signatures and several reference types are unsupported. WebAssembly modules have no system access unless the host explicitly supplies imports, such as a WASI environment.

See the [WebAssembly guide](https://tuki.js.org/docs/wasm) for import semantics, worker examples and API limitations.
