# Node-API

The extension targets Node-API addons, not V8, NAN, or the Node C++ ABI.
The standard runtime installs it automatically. Use `require()` or
`process.dlopen()` without environment flags. Minimal embedders can opt in.
Tuki supports loading precompiled Node-API addons without recompilation.
Node-API coverage is partial. Consult the [compatibility reports](https://tuki.js.org/compatibility) for tested packages.

## Implementation

- Native library loading, registration through `napi_register_module_v1`,
  per-addon environments, owner-thread entry, handle scopes, and exceptions.
- Primitives, UTF-8/UTF-16/Latin-1 strings, objects, arrays, properties,
  descriptors, native functions and classes, BigInt, Date, and promises.
- Strong and weak references, escaped handles, object wrapping, external
  values, type tags, finalizers, cleanup hooks, and instance data.
- Owned ArrayBuffer backing stores, typed arrays, DataView, and Node Buffer.
- Tokio blocking work with cancellation and owner-thread completion,
  thread-safe functions with bounded queues and event-loop liveness,
  and runtime async context snapshots.
- Unix loading and Windows delay-load-compatible executable exports.
- Partial libuv ABI emulation for native async notifications and timers, with
  a runtime-local loop handle, reference management and asynchronous close
  callbacks. Tokio and Tuki's existing timer queue drive all callbacks.

## Limitations

- GC-triggered finalizers are processed on owner-thread event-loop checkpoints.
- LibJS owned backing stores support fixed native data pointers. Arbitrary
  addon-owned backing stores are explicitly rejected with
  `napi_no_external_buffers_allowed` instead of copying or transferring ownership.
  Pointers become invalid when their backing store is detached or destroyed.
- Libuv is not linked. `napi_get_uv_event_loop` returns a runtime-local
  loop handle for the emulated functions only. Addons cannot use libuv's
  private struct fields or pass this handle to an independently linked libuv.
  I/O polling, sockets, loop creation/running, work requests and other handle
  types are not implemented. `uv_default_loop()` is available during native
  calls and returns the current runtime's loop, including inside workers.
- Version queries and negotiation, legacy constructor registration, async
  cleanup hooks, newer APIs, ESM native addon loading, and full async-hooks
  semantics are incomplete.
- Native addons execute arbitrary machine code in the host process. They are not sandboxed.

## Tests

```sh
cargo test -p tuki-napi
cargo build -p tuki-cli
bash extensions/napi/tests/smoke.sh target/debug/tuki /path/to/node/include/node
```

The C fixture exercises actual ABI calls, module registration, caching,
exception identity, nested calls, escaped handles, references, native classes,
BigInt, Buffer and typed array writes, async work, and thread-safe callbacks.
A second C fixture uses the actual libuv headers and checks handle sizes,
cross-thread notification coalescing, repeating timers, reference changes and
asynchronous closes. The smoke runner requires completion markers, so a
prematurely exited event loop cannot silently pass.

## Upstream references

Deno's Node-API implementation: https://github.com/denoland/deno/tree/main/ext/napi
(`lib.rs`, `value.rs`, `js_native_api.rs`, `node_api.rs`).
Deno's V8 handles, weak references, task dispatch, and export list were design
references. Its [libuv compatibility layer](https://github.com/denoland/deno/blob/main/ext/napi/uv.rs)
is also a design reference for the libuv ABI bridge. The LibJS implementation was written independently without copying Deno source.

Node's public Node-API headers define the ABI signatures, layouts and statuses:
https://github.com/nodejs/node/tree/main/src.
