# Node-API implementation notes

The goal is loading existing Node-API addons, not the V8/NAN or Node C++ ABI.
The extension exports an experimental subset of the Node-API C ABI on Unix.
The standard runtime installs the extension automatically. Use `require()` or
`process.dlopen()` without environment flags. Minimal embedders can select the
extension explicitly. A complete Node-API version is not advertised yet.

## Upstream reference

Deno's implementation: https://github.com/denoland/deno/tree/main/ext/napi
Files inspected: lib.rs, value.rs, js_native_api.rs, node_api.rs.
Deno uses V8 local handles, global/weak references, V8 task spawners and an
explicit export list. These are design references, not copied source.
If porting source later, retain its original copyright header and applicable
MIT license text (https://github.com/denoland/deno/blob/main/LICENSE).
Use Node's public Node-API headers as the ABI contract, including exact
signatures, layouts and status values.

## Implementation order

1. Establish a stable per-addon environment, VM ownership, owner-thread checks,
   callback entry/exit guards, local and escapable scopes, last-error state
   and pending exceptions. The existing Persistent type supplies strong roots.
   The initial arena uses environment-local IDs: before exposing handles,
   ensure foreign environment handles cannot alias another environment's IDs.
2. Implement synchronous primitives, strings (including UTF-16), object
   properties, arrays, callback info, native functions and exceptions. Use
   C fixtures to verify the ABI, rather than only Rust callers.
3. Implement loading with platform-specific symbol exports and
   napi_register_module_v1. Handle version negotiation and registration errors.
   Add process.dlopen and CommonJS .node resolution/caching; ESM import support
   can follow Node's interop behavior. Keep libraries alive while callbacks,
   finalizers or outstanding work may call their code. Reject unsupported
   legacy addons safely. Do not report process.versions.napi until a complete
   supported version is implemented.
4. Implement strong/weak references, wrap/unwrap, finalizers, external values,
   array buffers, typed arrays, Buffer and promises. Verify LibJS weak-handle
   and external backing-store support; add engine bindings where necessary.
   Copying buffers or rooting all weak references permanently is not parity.
5. Implement async work via Tokio blocking workers and owner-thread completion,
   thread-safe functions with queue bounds and ref/unref liveness, cleanup
   hooks and async context propagation. Worker threads must never access
   LibJS values. Drain/cancel outstanding work before destroying the VM.
6. Audit each version's required symbols and behavior against Node's addon
   test suite and real napi-rs fixtures. Windows needs explicit PE export and
   delay-load/import handling; Unix needs executable symbol visibility.
   Embedding hosts may need their own linker configuration.

## Initial acceptance criteria

- A C addon exports a function which adds numbers and throws a JS exception.
- Nested native-to-JS-to-native calls preserve scopes and pending exceptions.
- GC stress does not collect live handles; scope closure releases their roots.
- Foreign environments and out-of-order scope closure cannot corrupt state.
- Repeated require returns cached exports; two Tuki instances remain isolated.
- Tests execute on Linux, macOS and Windows before claiming portability.

Native addons execute arbitrary machine code in-process. Node-API support is
not a sandbox for untrusted addons.
