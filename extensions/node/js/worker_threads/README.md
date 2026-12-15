# node:worker_threads (experimental)

The shared transport lives in `extensions/workers`. The Web and Node interfaces
use the same native queues and runtime factory.

Workers, message channels and broadcast channels use OS-thread-owned Tuki runtimes and native queues. Ordinary structured clone values,
including cyclic graphs and typed arrays, are sent as VM-independent records.

Currently unsupported: transfer lists, transferable ports, SharedArrayBuffer across
VMs, platform objects, worker `stdin`, `SHARE_ENV`, enforced resource limits,
cross-thread profiling other than `getHeapStatistics()`. The shared lock manager supports the documented locks API. The eval entry is evaluated as an ES module, not Node's
CommonJS eval wrapper. The standard runtime provides a worker factory; embedders
must opt in explicitly. This is not yet full Node compatibility.
