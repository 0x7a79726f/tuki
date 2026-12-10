# Runtime integration tests

Run the checks from the workspace root:

```sh
cargo fmt --all --check
cargo check --workspace
cargo test --workspace
cargo test --workspace --no-default-features
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --release
cargo test --workspace --release --no-default-features
cargo build -p tuki-cli --release
```

The optional Node.js differential tests require `node` on `PATH`:

```sh
cargo test -p tuki-cli --test cli -- --ignored
cargo test -p tuki-cli --release --test cli -- --ignored
pnpm test:npm
```

It compares callback validation, microtask ordering, callback arguments and `this`,
immediate cancellation, and checkpoints between host callbacks. It is excluded
from the default suite so that building Tuki does not require another runtime.

## Coverage

- `crates/tuki-runtime/tests/runtime.rs` exercises the public embedding API with real
  JavaScript modules and temporary filesystem fixtures: built-in aliases,
  canonical filesystem paths, cycles, static and dynamic imports, cached private
  modules, reserved entrypoint names, and attempted trust impersonation.
- The same suite covers asynchronous filesystem work, concurrent and unawaited
  operations, callback re-entry, error propagation, imported top-level await,
  unresolved awaits, timers, cancellation, microtasks across dispatch batches,
  execution-future cancellation, garbage collection, and independent instances.
- `crates/tuki-core/tests/native_ops.rs` registers test operations through the
  existing `#[op]` and `generate_ops_module!` macros. It tests successful values,
  argument and result conversion failures, rejected operations, panicking Tokio
  tasks, aborted futures, and stale native completions.
- An event-loop unit test verifies that an interval cannot accumulate completion
  messages while JavaScript dispatch is blocked.
- `crates/tuki-cli/tests/cli.rs` runs actual child processes and checks exit codes,
  diagnostics, private-module restrictions, host-work liveness, and termination.
- `crates/tuki-core/tests/module_analysis.rs` and `crates/tuki-runtime/tests/modules.rs` cover source metadata,
  media/format separation, TypeScript graphs, compiled built-ins, mapped stacks,
  private access, and JavaScript-only builds. See [module loading](modules.md) and
  [module benchmarks](module-benchmarks.md) for module-loading measurements. See
  [extensions](extensions.md) and [extension benchmarks](extension-benchmarks.md) for
  the current architecture and migration measurements.

The extension suite in `crates/tuki-runtime/tests/extensions.rs` verifies minimal
construction, selection, ordering, invalid registrations, private access, state,
bootstrap failures, cancellation, and mapped extension stacks. The external fixture
in `tests/extension-fixture` imports core as `engine` and compiles its own TypeScript.
The existing standard runtime tests retain their coverage after moving from core.

- `crates/tuki-runtime/tests/process.rs` covers the `Buffer` and `process` globals and
  their descriptors, module identity across ESM and CommonJS, embedder configuration,
  per-runtime environments, validation errors, `nextTick` ordering and failure, and exit
  requests. CLI tests check script arguments, exit statuses, and Node differential output for
  `nextTick` ordering and `process.exit()`. See [Node.js process support](node-compat.md).
- Module interop scenarios that could reach QuickJS's evaluating-module assertion run in
  separate CLI processes. `crates/tuki-core/tests/engine_modules.rs` reproduces the abort
  itself in a child test process. A memory test checks that repeated `require()` of ES
  modules does not retain a probe module per call.
- Console color tests cover pipes on every platform and a pseudo-terminal on Unix,
  with Node's `FORCE_COLOR`, `NO_COLOR`, `NODE_DISABLE_COLORS`, and `TERM` precedence.

Tests use isolated temporary directories. The Unix pseudo-terminal test uses `libc` as a
development dependency.
Asynchronous tests have deadlines; CLI tests also have a process watchdog.
Symlink and colon-containing filename tests run on Unix only.

## Microtasks and rejection policy

`queueMicrotask(callback)` validates its callback synchronously, returns
`undefined`, and enqueues the callback with `rquickjs::Function::defer`. This uses
the same QuickJS FIFO job queue as promise reactions, without creating a promise
or depending on mutable promise methods. Callbacks receive no arguments and an
undefined `this` value (ordinary non-strict functions apply JavaScript's usual
`this` conversion). The global is writable, configurable, and non-enumerable.

The [HTML microtask algorithm](https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#microtask-queuing)
defines the callback behavior. Tuki reports thrown microtask exceptions through
its existing runtime error result; execution stops on such an exception.

QuickJS's host promise rejection tracker retains the promise identity and reason
until the next microtask checkpoint. Attaching a rejection handler within that
checkpoint removes the entry. After draining jobs and inspecting the main module
evaluation promise, the first remaining rejection returns
`TukiError::UnhandledPromiseRejection`. Error messages and stacks are retained
where available. Error getters run without a scheduler-state borrow, and throwing
getters cannot leave a pending exception in the context.

This follows the checkpoint boundary used by
[HTML rejection tracking](https://html.spec.whatwg.org/multipage/webappapis.html#unhandled-promise-rejections),
with a fatal runtime-result policy. A handler scheduled in a later host callback
is too late. The CLI prints the error and exits with status 1. There are no browser
`unhandledrejection`/`rejectionhandled` events or Node.js `process` listeners.

Pending host tasks and retained rejection records are released when execution
fails, its Rust future is dropped, or the runtime is destroyed. The tracker holds
only weak access to event-loop state, avoiding a runtime ownership cycle.

## Continuous integration

`.github/workflows/ci.yml` runs on Linux, macOS, and Windows for pushes to `main` and pull
requests:

- Formatting, types, and lints on Linux: `pnpm format:check`, `pnpm typecheck`, and Clippy
  with warnings denied for default and JavaScript-only features.
- `cargo check` and `cargo test --workspace` on each platform in debug and release, with
  and without runtime TypeScript.
- The minimal core, each extension crate, the external extension fixture, and
  `tuki-runtime` with single extension features.
- Node.js differential tests and the npm smoke suite with Node.js 24.22.1 and the pnpm
  lockfiles.

The workflow skips no tests by platform. Tests that need Unix APIs, such as symlinks,
colons in file names, and the pseudo-terminal, use `cfg(unix)` and say why. Benchmarks are
not part of CI because shared runners are too noisy for pass or fail decisions. The workflow
does not publish anything.

## Validation and benchmarks

Validation was performed on macOS arm64 with Rust 1.99.1 and Node.js 24.22.1.
Linux and Windows execution have not been verified in this change.

The existing immediate benchmarks were run directly against optimized binaries:

```sh
./target/release/tuki examples/bench/immediate.js
./target/release/tuki examples/bench/immediate-batch.js
```

For the December 10, 2026 measurement, the unmodified binary from
`a31201bdf42a6196e58dafe13bedcdf9a11f8cd3b54055a04267b9ee29b84e7a` was retained
before editing. Both binaries received five warmup runs per benchmark, followed
by 30 measurements each in alternating order. Median wall times, including
process startup, were:

| Benchmark                  | Baseline |  Updated |
| -------------------------- | -------: | -------: |
| 100,000 chained immediates | 25.46 ms | 25.70 ms |
| 100,000 queued immediates  | 44.89 ms | 42.42 ms |

These narrow measurements do not establish general runtime performance. They
do not measure sustained rejection-heavy workloads or memory consumption.

## Remaining boundaries

- Cancellation aborts Tokio futures and releases JavaScript handlers. Filesystem
  work already submitted to a blocking worker may still finish; completed side
  effects are not rolled back.
- After a fatal JavaScript exception, embedders should discard the runtime.
  QuickJS owns already-queued jobs, and global/module state is not rolled back.
- Deadlines cannot interrupt infinite synchronous JavaScript or an endlessly
  replenished microtask queue. Execution and resource limits remain unimplemented.
- This suite verifies the existing API subset. Package resolution, `file:` URL
  imports, `import.meta.url` initialization, timer handles with `ref`/`unref`,
  AbortSignal APIs, and full Node.js compatibility remain outside that subset.
