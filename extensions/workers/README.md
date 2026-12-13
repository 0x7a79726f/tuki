# Web Workers

The optional `workers` runtime feature installs the shared native transport and
global Worker, MessageChannel, MessagePort, BroadcastChannel, MessageEvent and
ErrorEvent constructors. It does not require the Node extension. The standard
builder provides the runtime factory; custom embedders must supply a factory
that recreates their permitted extension set.

Local classic and module worker entries run in a thread-owned Tuki runtime.
Workers receive a global self, postMessage, close, and event target operations.
Relative worker paths are resolved against the process working directory; use
new URL('./worker.mjs', import.meta.url) for module-relative paths.

This is an experimental implementation. Remote scripts, importScripts,
transfer lists, SharedArrayBuffer transport, complete worker global scope
interfaces and browser origin isolation are not implemented. The Web and Node
frontends have separate JS interfaces; both use the same broadcast registry.
