# node:cluster

Process clustering uses child_process fork and authenticated IPC. Primary and worker identity,
Worker, setupPrimary/setupMaster, fork, workers, message/online/fork/disconnect/exit events,
Worker.send/kill/disconnect and cluster.disconnect are supported. Workers initialize before
user code, even without importing cluster.

On Linux and macOS, nonexclusive TCP, HTTP and HTTPS listeners share ports via SO_REUSEPORT.
The primary coordinates endpoint selection, including listen(0), and reports listening events.
Each worker accepts connections directly from the kernel. The operating system distributes connections instead of Node's primary-owned round-robin scheduler. Exclusive listeners bind independently. Shared
ports are unsupported on Windows and other targets. Native handle passing, UDP clustering,
and inspector port allocation remain unsupported.

The advanced serialization option uses Tuki's structured records for cyclic object graphs,
BigInt, Date, RegExp, Map, Set, ArrayBuffer, typed arrays and Error values. Buffer values arrive as Uint8Array. SharedArrayBuffer, runtime-local platform objects, native handles and
V8 wire interoperability are not supported.
