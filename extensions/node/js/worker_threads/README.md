# node:worker_threads

Each worker runs a separate Tuki runtime on an OS thread. Worker messaging uses the same native transport as Web Workers.

Workers support message channels, broadcast channels, cyclic structured clone values and typed arrays. They can share fixed-length `SharedArrayBuffer` memory, compiled WebAssembly modules and shared WebAssembly memory. The lock manager is shared by runtimes in the same worker family.

`postMessage()` supports transfer lists containing message ports and `ArrayBuffer` objects. Use the `transferList` constructor option to transfer objects in `workerData`. Transferring a port moves its channel endpoint. Transferring a buffer copies its contents and detaches the original.

Growable shared buffers cannot be sent between runtimes. Worker `stdin`, `SHARE_ENV` and enforced resource limits are unsupported. `getHeapStatistics()` is available, but other worker profiling APIs are unsupported. Worker eval uses ES modules rather than Node's CommonJS wrapper.

The standard runtime supplies a worker factory. Custom embedders must provide one.

See the [workers guide](https://tuki.js.org/docs/workers) for examples and messaging semantics.
