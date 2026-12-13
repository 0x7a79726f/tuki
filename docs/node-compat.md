# Node.js process, Buffer, and scheduling

The `node` extension provides a subset of Node's process model: `Buffer` and `process`
globals, `node:process`, `process.nextTick()`, and exit requests. Minimal runtimes built
with `tuki_core::Tuki::builder()` do not define these globals.

## Globals

`globalThis.Buffer` and `globalThis.process` are accessor properties, as in Node. They are
non-enumerable and configurable, and their getter and setter functions are named `get` and
`set`. Assigning a global replaces the value but keeps the accessor. Neither module loads
until its global is first read, so runtimes that never touch them pay only for defining
the two accessors during bootstrap.

The globals use the same objects as the modules:

```js
import process, { env } from 'node:process';
import { Buffer } from 'node:buffer';

process === globalThis.process; // true
process === require('process'); // true
Buffer === require('buffer').Buffer; // true
```

`Buffer` is the existing `node:buffer` implementation. `Buffer.alloc()` zero-fills.
`Buffer.allocUnsafe()` still allocates zero-initialized memory, because Tuki does not expose
uninitialized memory to JavaScript.

## `node:process`

The module is available as `node:process` and `process`. Its default export is the process
object. Named exports cover the same properties. As in Node, the named `exitCode` export is
not updated when `process.exitCode` changes.

| Member                                    | Behavior                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `argv`, `argv0`, `execArgv`, `execPath`   | From the embedder's `ProcessConfig`. Empty by default.                         |
| `env`                                     | A per-runtime copy of `ProcessConfig::env`. Empty by default.                  |
| `platform`, `arch`                        | Node's names for the compile-time target, such as `darwin` and `arm64`.        |
| `pid`, `ppid`                             | The host process IDs.                                                          |
| `version`, `versions`, `release`          | Tuki version and commit, LibJS revision. See below.                            |
| `exitCode`                                | Validated like Node and reported to the embedder after normal completion.      |
| `cwd()`                                   | The host working directory. Filesystem APIs resolve relative paths against it. |
| `uptime()`, `hrtime()`, `hrtime.bigint()` | Monotonic time since the runtime was created.                                  |
| `memoryUsage()`, `memoryUsage.rss()`      | Host RSS. Heap fields are 0. See below.                                        |
| `nextTick(callback, ...args)`             | See [`process.nextTick`](#processnexttick).                                    |
| `exit(code)`                              | Requests runtime termination. See [exit](#exit).                               |

Argument validation follows Node, including `ERR_INVALID_ARG_TYPE` and `ERR_OUT_OF_RANGE`
codes for `hrtime()`, `nextTick()`, `exit()`, and `exitCode`. Exit codes accept integers
and integer strings and are stored as 32-bit integers, so `process.exitCode = 2 ** 40`
reads back as `0` in both runtimes.

`process.env` coerces assigned values to strings. It rejects symbol keys and accessor or
non-writable property descriptors with Node's errors. On Windows, names are matched without
regard to case. Changes never reach the host environment or another runtime.

### Embedder configuration

Embedders pass process metadata through builder state. Nothing in core or the extension reads
the host arguments or environment, so an embedded runtime does not inherit secrets from the
application by accident.

```rust
use tuki_runtime::ProcessConfig;

let runtime = tuki_runtime::builder()
    .state(ProcessConfig {
        argv: vec!["/usr/bin/app".into(), "/srv/main.js".into()],
        argv0: "app".into(),
        exec_argv: Vec::new(),
        exec_path: "/usr/bin/app".into(),
        env: vec![("MODE".into(), "production".into())],
    })
    .build()?;
```

Later `env` entries replace earlier ones with the same name. The standalone CLI fills the
configuration from the host. `argv` is the executable path, the absolute script path, and the
arguments after the script. `argv0` is the original first argument, and `execArgv` is empty.

### Versions

`process.version` is `v` followed by the Tuki version. `process.versions` contains `tuki`,
`tukiCommitHash`, and `libjs`, and `process.release.name` is `tuki`. `libjs` is the
40-character Ladybird commit that Tuki's LibJS was built from. `tukiCommitHash` is
the full Git commit hash resolved when Tuki was built. It is absent when the build had no
repository metadata. See [builds and diagnostics](builds.md). There is no `versions.node` or
`versions.v8`. Libraries that check `process.versions.node` to detect Node treat Tuki as
another runtime, which is accurate.

### Memory usage

`rss` is the host resident set size for the whole process, including other runtimes.
LibJS has no public API for heap statistics, so `heapTotal`, `heapUsed`, `external`, and
`arrayBuffers` are always 0. Tuki does not estimate them.

RSS comes from `/proc/self/status` on Linux, `proc_pidinfo` on macOS, and
`GetProcessMemoryInfo` on Windows. Other platforms throw an error.

## `process.nextTick`

Each runtime keeps a FIFO tick queue in its event loop, separate from LibJS promise jobs
and from `setImmediate`. Core exposes it through `tuki_core::scheduling::queue_tick`. The
Node extension validates the callback, then stores it and any extra arguments.

A checkpoint runs every queued tick, then every promise job, and repeats until both queues
are empty. Ticks queued by a tick run in the same pass. This is Node's
`processTicksAndRejections` loop. Checkpoints run after initial evaluation and after each
host callback, such as a timer, an immediate, or a native operation completion.

The entrypoint format changes the first checkpoint, as in Node 24:

- A CommonJS entrypoint runs ticks before promise jobs queued during evaluation.
- An ES module entrypoint is evaluated from a promise job. Promise jobs queued during
  evaluation run first, then ticks.

```js
process.nextTick(() => console.log('tick'));
Promise.resolve().then(() => console.log('promise'));
// main.cjs: tick, promise
// main.mjs: promise, tick
```

A native completion resolves its promise inside a host callback, so its `.then` handler runs
as a promise job in that checkpoint, before ticks it queues. Differential tests compare these
orders with Node, including nested ticks, `queueMicrotask`, `async` functions, timers,
immediates, and filesystem completions.

Queued ticks keep the runtime alive until they run. An exception thrown by a tick ends the
execution with that exception, like other uncaught errors. Remaining ticks are released when
execution fails, is cancelled, or the runtime is dropped. A runtime that never calls
`nextTick` pays one queue check per checkpoint and no allocation.

Differences from Node:

- There are no `process.on('uncaughtException')` or other process events, so a throwing
  tick cannot be recovered.
- Unhandled rejections are checked after each checkpoint instead of inside Node's tick loop.
  Programs that attach a handler within the same checkpoint behave the same way.
- Async context propagation, `AsyncLocalStorage`, and `async_hooks` are not implemented.

## Exit

`process.exit(code)` asks the runtime to stop. It never calls `std::process::exit`. The
request records the code and interrupts the LibJS VM. `catch` and `finally`
blocks do not run, `async` functions cannot intercept it, and the event loop stops before
running more ticks, promise jobs, or host callbacks. Pending native operations are aborted
and retained callbacks are released.

Embedders receive `TukiError::Exit(code)` from `execute_main_module` and related methods.
After normal completion, `Tuki::exit_code()` returns the last `process.exitCode`. The CLI maps
both to its OS exit status and uses status 1 for uncaught errors, as Node does. Unix keeps the
low eight bits of the code. Windows keeps the full 32-bit value.

A LibJS interrupt cannot be cleared, so a runtime that exited runs no more JavaScript. Later
calls to `execute_main_module` and related methods return `TukiError::Terminated`. Drop the
runtime and build a new one instead.

## Terminal colors

`console` colors its output when Node would, using the runtime's `process.env`:

1. `FORCE_COLOR` set to an empty string, `1`, `2`, `3`, or `true` enables colors, even for
   pipes. Any other value, including `0`, disables them.
2. Otherwise output that is not a terminal is plain. A non-empty `NO_COLOR` or
   `NODE_DISABLE_COLORS`, or `TERM=dumb`, also disables colors.
3. Otherwise Tuki follows Node's `getColorDepth()`: Windows, `TMUX`, supported CI services,
   TeamCity 9.1 or later, known `TERM_PROGRAM` values, `COLORTERM`, and Node's list of `TERM`
   names enable colors.

An embedded runtime with an empty environment colors terminal output only through these
rules, so it usually prints plain text. Tests cover pipes on every platform and a
pseudo-terminal on Unix. Windows terminal detection is not tested because there is no POSIX
pseudo-terminal API there.

## `node:url` and `node:querystring`

`node:url` provides `URL`, `URLSearchParams`, `URLPattern`, `domainToASCII()`,
`domainToUnicode()`, `fileURLToPath()`, `fileURLToPathBuffer()`, `pathToFileURL()`,
`urlToHttpOptions()`, `format()`, and the legacy `Url`, `parse()`, `resolve()` and
`resolveObject()` APIs. Globals, ESM and CommonJS share constructors. File conversion
supports Windows and POSIX overrides. The filesystem extension reuses the converter.

The legacy parser and `node:querystring` port Node 24.22.1's algorithms. Query strings
support duplicate keys, custom separators and codecs, and key limits. They are kept
separate from modern search-parameter semantics. Node-specific argument validation
is enabled only when the Node URL descriptor is installed.

Blob object URLs and legacy deprecation warnings are deferred. Engine-generated
error wording and Node's platform-dependent URLPattern group enumeration can differ.
See [URLs](url.md), [the test manifests](../tests/node/url/manifest.json), and
[URL measurements](url-benchmarks.md) for exact coverage and limitations.

## npm packages

The opt-in smoke suite in `tests/npm-smoke` runs pinned versions of lodash, lodash-es, zod,
nanoid, hono, semver, normalize-url, and ufo under Node and Tuki and compares the output line by line. It covers
ESM and CommonJS entrypoints, `require()` of ESM, deep cloning, templates, debouncing
with timers, zod transforms and async refinements, hono routing, and semver ranges.

lodash now detects the global `Buffer`. nanoid's secure generator uses
`crypto.getRandomValues()` and matches Node. The suite also covers uuid, crypto-js, and jose
HS256 signatures and JWT helpers. See [cryptography](crypto.md).

```sh
pnpm test:npm:install
pnpm test:npm
```

## Limitations

See [the milestone measurements](node-compat-benchmarks.md) for size, startup, and
scheduling costs.

Only the members listed above exist. `process.on`, `emit`, `stdout`, `stderr`, `stdin`,
`chdir`, `kill`, signals, `title`, `emitWarning`, `cpuUsage`, `resourceUsage`, and
`getBuiltinModule` are not implemented. The process object is not an `EventEmitter`.
