# node:worker_threads (experimental)

The shared transport lives in `extensions/workers`. The Web and Node interfaces
use the same native queues and runtime factory.

Workers, message channels and broadcast channels use OS-thread-owned Tuki runtimes and native queues. Ordinary structured clone values,
including cyclic graphs and typed arrays, are sent as VM-independent records. Workers can share fixed-length SharedArrayBuffer memory and send compiled WebAssembly modules and shared WebAssembly memory.

Transfer lists can move message ports and `ArrayBuffer` objects, and `transferList` sends ports in `workerData`. Growable SharedArrayBuffer across VMs, worker `stdin`, `SHARE_ENV`, enforced resource limits and cross-thread profiling other than `getHeapStatistics()` are unsupported. The shared lock manager supports the documented locks API. The eval entry is evaluated as an ES module, not Node's
CommonJS eval wrapper. The standard runtime provides a worker factory. Custom embedders must supply one. See the [workers guide](https://tuki.js.org/docs/workers) for options and messaging semantics.
