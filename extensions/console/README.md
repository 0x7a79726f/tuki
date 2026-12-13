# tuki-console

Console formatting and output for the standard runtime.

## API

The global `console` and the `node:console` module. Like Node, the global console is a configurable, non-enumerable global property, its methods are bound own properties, and `node:console` exports the same object and its methods. Messages use `util.format()` placeholders (`%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%`). Grouping, counters, timers, assertions, traces and `console.table()` follow Node 24.

`new Console(stdout, stderr, ignoreErrors)` and `new Console(options)` write to objects with a `write(chunk)` method and validate their options like Node. They accept the `stdout`, `stderr`, `ignoreErrors`, `colorMode`, `inspectOptions` and `groupIndentation` options.

Differences from Node:

- Warnings for unknown timer and counter labels are written to stderr as `Warning: ...` lines when they happen. Console warning paths have not yet been wired to `process.emitWarning()`.
- `console.clear()` does nothing, because the global console writes to the process without a terminal stream object.
- `%o` uses `util.inspect()` with a depth of 4 but without hidden properties, which Tuki's inspector does not support.
- Write errors on stdout and stderr, such as a closed pipe, are ignored.

The extension also installs synchronous terminal dialogs: `alert(message)` waits for a line, `confirm(message)` accepts y/yes (otherwise false), and `prompt(message, defaultValue)` returns the entered string or the default on an empty line. EOF returns null from prompt and false from confirm. These functions block the owning VM thread; they read stdin and flush stdout, including with redirected input.

## Integration

Runtime extension name: `console`. Required extensions: [`node`](../node).

Included by the standard runtime through its `console` Cargo feature. Embedders using the minimal core builder must register `tuki_console::init()` and all required dependencies (including transitive ones).

The TypeScript implementation uses Node inspection and color configuration. A native `print` operation writes formatted lines to stdout or stderr, and `monotonicNow` provides the clock for `console.time()`. Console is not available in a minimal runtime unless installed.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
