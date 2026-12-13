# node:cluster

Process clustering uses child_process fork and authenticated IPC. Primary and worker identity,
Worker, setupPrimary/setupMaster, fork, workers, message/online/fork/disconnect/exit events,
Worker.send/kill/disconnect and cluster.disconnect are supported. Workers initialize before
user code, even without importing cluster.

On Linux and macOS, nonexclusive TCP, HTTP and HTTPS listeners share ports via SO_REUSEPORT.
The primary coordinates endpoint selection, including listen(0), and reports listening events.
Each worker accepts connections directly from the kernel; distribution is OS-dependent, not
Node's primary-owned round-robin scheduling. Exclusive listeners bind independently. Shared
ports are not supported on Windows or other targets yet. Native handle passing, UDP clustering,
inspector port allocation and advanced IPC serialization remain unsupported.
