# node:ffi

Experimental C ABI foreign function calls. Available without a CLI flag in the
standard Tuki runtime. Uses bundled libffi through the Rust libffi crate and
libloading for dynamic library ownership. The module uses the node: scheme only.

Supports DynamicLibrary, dlopen/dlclose/dlsym, cached symbol signatures,
scalar and pointer arguments, exact bigint int64/uint64 values, temporary UTF-8
C strings, direct pointers to fixed non-shared JavaScript buffers, primitive
memory access, copy-based Buffer/ArrayBuffer conversion and exports.

This API executes arbitrary native code with the process's privileges. It is
not a sandbox. Embedders must omit the node-ffi extension when untrusted code
is involved. Invalid addresses, incorrect signatures and freed or detached
memory can crash the process. Keep the original JS allocation alive and never
resize, detach or transfer it while native code uses the address. Raw pointers
do not root or pin a JS allocation. Native calls run synchronously on the VM
thread and can block it. Only the caller knows the correct ABI and lifetimes.

Callbacks (registerCallback/unregisterCallback/refCallback/unrefCallback) and
zero-copy foreign ArrayBuffer/Buffer views are explicitly unsupported in this
first implementation. copy:false throws rather than silently copying. Those
require a separate LibJS re-entry and external-memory ownership design.
Resizable and shared JS backing stores are rejected for direct pointer use.
The initial call path uses libffi's generic CIF machinery, not Node's optimized
assembly trampolines. System-specific error messages and the complete Node
differential suite remain unverified.
