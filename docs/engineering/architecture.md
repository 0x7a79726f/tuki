# Architecture

## Project structure

- `crates/tuki-core`: Engine lifecycle, event loop, module pipeline, extension registry, native state, source maps, primordials, and microtasks.
- `crates/tuki-runtime`: Standard runtime builder and Cargo feature selection.
- `extensions/{console,crypto,encoding,events,structured-clone,timers,fs,node,webidl}`: Statically linked API implementations and their TypeScript sources.
- `tests/extension-fixture`: External extension using a renamed core dependency.
- `crates/tuki-cli`: Standalone command-line interface.
- `crates/tuki-macros`: Procedural macros for native operations and built-in module registration.
- `crates/tuki-transpiler`: Internal Oxc integration shared by runtime TypeScript and Cargo build-time compilation.
- `examples`: Executable examples and benchmarks.

## API compatibility

Implement APIs in the following order of preference:

1. Web Standard APIs, following WHATWG, ECMAScript, and WinterTC specifications.
2. Node.js compatibility APIs.
3. Tuki-specific APIs where no suitable standard exists.

For Node.js compatibility, compare behavior against Node.js itself, including argument validation, return types, error handling, and edge cases.

Do not claim full compatibility when only a subset of an API is implemented.

## JavaScript engine

`libjs-sys` owns the pinned Ladybird source, Rust overlay, raw FFI, C++ host
adapter, native archives, ICU, and native build and link configuration. Tuki consumes
its engine crate re-exports and callback ABI. Update the engine in `libjs-sys`, then
update Tuki's dependency after the matching native archives pass their platform matrix.

The workspace pins `libjs-sys` to an exact Git revision. Keep the setup action in
`.github/actions/libjs` at that same revision. It selects source mode when the pinned
commit has no native archive for the host, and owns all native tooling and caching.
For local development, temporarily replace the Git dependency with a sibling path,
then restore the reviewed Git pin before committing.

`.github/workflows/libjs-update.yml` checks once every 24 hours, and on manual
dispatch, for a newer completed `libjs-sys` pin. It uses the pin commit produced by
the upstream release workflow, not upstream `HEAD` and not the native archive tag.
The resolve job has read-only permissions. It verifies the published GitHub release
and required native archives, then prepares `Cargo.toml`, `Cargo.lock`, and the setup
action pin. The publish job opens or refreshes an automated pull request. It does not
merge that pull request, and it never closes a manually created one.

GitHub does not start `pull_request` workflows for pull requests opened with
`GITHUB_TOKEN`. After the updater opens a pull request, it dispatches CI on the
branch. Repository settings must allow GitHub Actions to create pull requests and
must grant the workflow read and write permissions. A maintainer can also close and
reopen the pull request to start the usual `pull_request` checks.

Use `libjs_sys::libjs_rust::api` to embed LibJS. Tokio scheduling and runtime lifecycle
remain in Tuki. Do not add native engine build logic or C++ bindings to this repository.
Keep engine types behind `tuki_core::values` and core internals. There is one engine: do
not add a second backend or a generic engine abstraction.

LibJS may use its own threads. Do not disable parallel marking or asynchronous JIT
compilation. JavaScript execution, native operations, and non-thread-safe extension state
stay on the VM's thread. Host state cells must be traced only on that thread. Tokio stays
the only host scheduler, and LibCore work must never keep a runtime alive. Dropping a
runtime cancels host work and releases roots before the VM is destroyed. Keep the design
compatible with a future LibWeb integration, but do not add browser APIs.

Upstream limitations are documented in `apps/website/content/docs/libjs.mdx`. Keep their tests failing rather
than weakening them, so a newer LibJS revision shows the fix.

## Runtime architecture

- LibJS is responsible for JavaScript execution and promise jobs.
- Tokio is responsible for asynchronous native work.
- Tuki owns host task scheduling, callback dispatch, runtime liveness, and microtask checkpoints.
- Preserve the custom event loop. Do not replace it with `AsyncRuntime` or introduce a competing event loop.
- Keep CLI-specific execution policy separate from the core runtime.
- The core runtime must remain usable as an embedded library.
- Multiple runtime instances must maintain independent state.
- Avoid process-wide mutable state.
- `tuki compile` adds a payload to a copy of the `tuki` executable with libsui. The CLI checks
  for the payload before parsing arguments and then runs the embedded application with the
  options stored in it. Keep that check fast: it runs on every start of every `tuki`.
- Cross-compilation uses published release executables of the same version, verified against
  `SHA256SUMS` and cached under `TUKI_CACHE_DIR`. Keep `release::TARGETS`, the release
  workflow and the `target` enum in `apps/website/src/schemas/tuki.mts` in sync.

## Node process model

Expose implemented APIs by default whenever their runtime extension is enabled. Do not port
Node's experimental, no-experimental, or release-transition CLI switches merely for flag
parity. Preserve the behavior of Tuki's published releases.
Keep flags that configure behavior or explicitly opt into capabilities (such as
`--localstorage-file`, `--random-seed`, and `--expose-gc`).

The `node` extension defines lazy `Buffer` and `process` accessors that match Node's
descriptors. The globals and `node:buffer`/`node:process` imports and requires must share
one object. Minimal runtimes define neither global.

Process metadata comes from `ProcessConfig` builder state. Core and extensions must not read
the host arguments or environment. The CLI copies them into the configuration. Each runtime
owns its `process.env`. Color decisions also use this environment.

`process.nextTick` uses the event loop's tick queue through `scheduling::queue_tick`. A
checkpoint runs ticks and promise jobs until both are empty. CommonJS entrypoints run ticks
first. ESM entrypoints drain promise jobs first. Compare ordering changes with Node 24.

`process.exit()` uses `termination::request_exit`. It interrupts the LibJS VM and the event
loop stops before more ticks, jobs, or host callbacks run. LibJS interrupts are permanent,
so later executions return `TukiError::Terminated`. Embedders receive
`TukiError::Exit`. Only the CLI calls `std::process::exit`. `process.versions.tuki`,
`tukiCommitHash`, and `libjs` identify the actual runtime, build commit and engine.
`process.version`, `process.versions.node`, and `process.versions.v8` expose fixed compatibility values for npm packages, not installed engines. Do not claim full Node/V8 compatibility or fabricate V8 heap statistics. See `apps/website/content/docs/node-compat.mdx`.

## Build metadata and diagnostics

`tuki_core::version` exposes the Tuki version and the optional build commit. The commit is
resolved once by `tuki_transpiler::build::emit_commit_hash` in the `tuki-core` build script.
Do not duplicate that logic or run `git` at runtime. Missing metadata means no commit, never
a placeholder. `TUKI_COMMIT_HASH` overrides detection, and an invalid value fails the build.
Never add a build timestamp or imply that the working tree was clean.

Only the CLI installs a panic hook. It prints the issue URL, version, commit, platform,
thread, panic message, location, and a backtrace to stderr, then exits with status 101. It
must not print arguments, environment variables, source, or runtime state, must not panic,
and must not send reports anywhere. Embedders keep their own hooks. Test real panics in
child processes, and never add a production path that panics on purpose. See
`apps/website/content/docs/builds.mdx`.

## Dependencies and platform support

When adding dependencies, consider their impact on executable size and startup latency.

Keep platform-specific functionality isolated. Preserve compatibility across macOS, Linux, and Windows where practical.
