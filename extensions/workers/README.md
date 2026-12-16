# Web Workers

The optional `workers` runtime feature installs the shared native transport and
global Worker, MessageChannel, MessagePort, BroadcastChannel, MessageEvent and
ErrorEvent constructors. It does not require the Node extension. The standard
builder provides the runtime factory. Custom embedders must supply a factory that recreates their permitted extension set.

Local classic and module worker entries run in a thread-owned Tuki runtime.
Workers receive a global self, postMessage, close, and event target operations.
Relative worker paths resolve against the current working directory. Use `new URL('./worker.mjs', import.meta.url)` for paths relative to the importing module.

Workers can share fixed-length `SharedArrayBuffer` memory. Compiled WebAssembly modules and shared WebAssembly memory can also be passed between workers. `postMessage()` accepts transfer lists of message ports and `ArrayBuffer` objects. A transferred `ArrayBuffer` is copied and then detached in the sender. Remote scripts, `importScripts()`, growable shared memory and browser origin isolation are unsupported. Web and Node workers share the broadcast registry and native transport.

See the [workers guide](https://tuki.js.org/docs/workers).
