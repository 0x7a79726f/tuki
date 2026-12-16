# Web Workers

The `workers` Cargo feature installs the global `Worker`, `MessageChannel`, `MessagePort`, `BroadcastChannel`, `MessageEvent` and `ErrorEvent` constructors. It is enabled in the standard runtime and does not require the Node extension.

Workers run local classic or module scripts in separate Tuki runtimes on OS threads. Worker globals include `self`, `postMessage()`, `close()` and event target methods. Relative worker paths resolve against the current working directory. Use `new URL('./worker.mjs', import.meta.url)` for a path relative to the importing module.

Workers can share fixed-length `SharedArrayBuffer` memory, compiled WebAssembly modules and shared WebAssembly memory. Transfer lists passed to `postMessage()` can contain message ports and `ArrayBuffer` objects. A transferred port moves to the receiver. A transferred buffer is copied before the sender's buffer is detached.

Remote worker scripts, `importScripts()`, growable shared memory and browser origin isolation are unsupported.

Web and Node workers share a native transport and broadcast registry. The standard builder provides a runtime factory. Custom embedders must supply a factory that installs their chosen extensions.

See the [workers guide](https://tuki.js.org/docs/workers).
