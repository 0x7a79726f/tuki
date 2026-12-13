# Node-API

The extension targets Node-API addons, not V8, NAN, or the Node C++ ABI.
The standard runtime installs it automatically. Use `require()` or
`process.dlopen()` without environment flags. Minimal embedders can opt in.
Tuki supports loading precompiled Node-API addons without recompilation.
The npm smoke tests for `@napi-rs/canvas` and `@webviewjs/webview` have been
reported passing on macOS. Node-API coverage is partial, and Tuki does not
advertise a specific Node-API version until its required APIs and behavior
have been validated.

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

## Limitations and validation

- The source export inventory is not a conformance result. Do not advertise
  `process.versions.napi` or claim support for an entire Node-API version
  until the corresponding ABI and behavioral tests pass.
- GC-triggered finalizers are processed on owner-thread event-loop checkpoints.
  Verify finalization and shutdown against Node's tests, including GC stress.
- LibJS owned backing stores support fixed native data pointers. Arbitrary
  addon-owned backing stores are explicitly rejected with
  `napi_no_external_buffers_allowed`; no silent copy or ownership transfer.
  Pointers become invalid when their backing store is detached or destroyed.
- Libuv is not the runtime event loop. `napi_get_uv_event_loop` returns a
  failure, not a fake `uv_loop_t` pointer.
- Version queries and negotiation, legacy constructor registration, async
  cleanup hooks, newer APIs, ESM native addon loading, and full async-hooks
  semantics still need work. Windows loading requires real delay-load tests.
- Native addons execute arbitrary machine code in-process; this is not a sandbox.

## Tests

```sh
cargo test -p tuki-napi
cargo build -p tuki-cli
bash extensions/napi/tests/smoke.sh target/debug/tuki /path/to/node/include/node
```

The C fixture exercises actual ABI calls, module registration, caching,
exception identity, nested calls, escaped handles, references, native classes,
BigInt, Buffer and typed array writes, async work, and thread-safe callbacks.
The smoke runner requires a completion marker, so a prematurely exited event
loop cannot silently pass.

## Upstream references

Deno's Node-API implementation: https://github.com/denoland/deno/tree/main/ext/napi
(`lib.rs`, `value.rs`, `js_native_api.rs`, `node_api.rs`).
Deno's V8 handles, weak references, task dispatch, and export list were design
references. The LibJS implementation is independent; no Deno source was copied.
When porting upstream code, retain copyright headers and applicable MIT license
text (https://github.com/denoland/deno/blob/main/LICENSE).

Node's public Node-API headers define the ABI signatures, layouts and statuses:
https://github.com/nodejs/node/tree/main/src.
