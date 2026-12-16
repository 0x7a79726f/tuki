# tuki-console

Console formatting and output for the standard runtime.

## API

The global `console` and the `node:console` module, adapted from Node's
`lib/internal/console`. Like Node, the global console is a configurable, non-enumerable global property, its methods are bound own properties, and `node:console` exports the same object and its methods. Messages use `util.format()` placeholders (`%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%`). Grouping, counters, timers, assertions, traces and `console.table()` follow Node 24. Timer and counter warnings go through `process.emitWarning()`, and `log`, `info`, `debug`, `warn` and `error` publish their arguments on the `console.*` diagnostics channels.

The global console reads `_stdout` and `_stderr` lazily from `process.stdout` and `process.stderr`. Until a script reads those streams, it writes through a native operation, so plain console output does not create stream objects and still works without the Node Streams extension. Once the streams exist, the console writes through them whenever the difference is observable, such as a replaced `write` method or queued chunks.

`new Console(stdout, stderr, ignoreErrors)` and `new Console(options)` write to Node writable streams and validate their options like Node. They accept the `stdout`, `stderr`, `ignoreErrors`, `colorMode`, `inspectOptions` and `groupIndentation` options. Like Node, a console that ignores errors still rethrows stack overflows from `write()`.

Differences from Node:

- LibJS reports a stack overflow as `InternalError` instead of V8's `RangeError`.
- The global console does not include the V8 inspector methods `profile`, `profileEnd`, `timeStamp`, `context` and `createTask`.

The extension also installs synchronous terminal dialogs: `alert(message)` waits for a line, `confirm(message)` accepts y/yes (otherwise false), and `prompt(message, defaultValue)` returns the entered string or the default on an empty line. EOF returns null from prompt and false from confirm. These functions block the VM thread while reading from stdin. They flush stdout even when input is redirected.

## Integration

Runtime extension name: `console`. Required extensions: [`node`](../node).

Included by the standard runtime through its `console` Cargo feature. Embedders using the minimal core builder must register `tuki_console::init()` and all required dependencies (including transitive ones).

The TypeScript implementation uses Node inspection, color detection and diagnostics channels. A native `print` operation writes formatted lines to stdout or stderr while the process streams are unobserved, and `monotonicNow` provides the clock for `console.time()`. Console is not available in a minimal runtime unless installed.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
