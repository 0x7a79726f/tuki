# Tuki

Tuki is a lightweight, embeddable JavaScript and TypeScript runtime written in Rust, powered by LibJS (Ladybird's JavaScript engine) through `libjs_rust::api` and Tokio.

The project prioritizes low startup latency, low memory consumption, predictable execution, embeddability, and standards compliance.

## Documentation location

User-facing documentation lives under `apps/website/content/docs` and is published through
the existing Fumadocs website. Update those MDX files when behavior changes. Do not add
redirect documents under `docs`. That directory retains machine-readable benchmark results.

## Documentation standards

- Write for the reader of the document, not for the agent or developer who just made a change. Public documentation describes the runtime as it exists, how to use it, and its actual limitations.
- Never put task instructions, test reminders, implementation-session summaries, acceptance criteria, unverified package claims, or statements about what must be tested before making a claim in public documentation. Use an issue, pull request, test plan, or this file for maintainer instructions. A contributor guide may explain a repeatable verification procedure.
- Check the implementation, exported types, CLI help, tests and release workflows before describing behavior. Update every affected README and documentation page in the same change. Remove obsolete limitations and future-tense descriptions of shipped features.
- Explain unsupported behavior in terms of its effect on the user. Do not hide real limitations or imply complete compatibility. Link to published compatibility results for measured package and standards support.
- Write natural sentences. Do not use em dashes or semicolons as a shortcut for joining separate thoughts. Split the sentence or rewrite it around the actual relationship between the ideas. Preserve punctuation required by code, commands, quoted text and formal notices.
- Use plain, specific technical English. Avoid promotional language, filler, redundant caveats, changelog-style narration, artificial contrasts and headings that merely repeat the text. Prefer a short working example to a list of vague capabilities.
- Keep the root README focused on what Tuki is, installation, a quick example and links to the documentation. Extension and crate READMEs explain their purpose, APIs and relevant implementation details. Keep detailed API references in the website documentation and avoid maintaining conflicting copies.
- Preserve license notices, attribution and historical benchmark provenance. Clearly label historical measurements with their version and conditions. Do not present them as current results.
- Before submitting documentation changes, check examples, commands, links, feature names and consistency across the affected pages. Run the website type check and build when available. Report checks not run in the pull request or handoff, not in the documentation.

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

LibJS Rust crates come from the pinned Ladybird revision prepared by
`tools/libjs/prepare_sources.py`, with the tracked Rust-only `fast-native.patch` overlay.
`libjs-sys` provides matching immutable native archives. Keep the base revision, overlay,
archive pin and `apps/website/content/docs/libjs.mdx` aligned. Preserve the native C++ ABI
when updating the overlay. Do not add unrelated engine patches. Native dependency source
builds remain explicit opt-in.

Use only `libjs_rust::api` to embed LibJS. The LibCore event-loop adapter in
`crates/tuki-core/native` is the only C++ in Tuki. Do not add other C++ engine bindings.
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

## Event loop

The event loop must:

- Drain pending microtasks after initial module evaluation and between host callbacks.
- Support top-level await involving native asynchronous operations.
- Remain alive while referenced host operations are pending.
- Terminate when no referenced work remains.
- Detect unresolved top-level await when no remaining work can resolve it.
- Ignore stale completion messages from cancelled operations.
- Release retained callbacks and promise handlers before destroying the LibJS VM.

Do not hold a `Ctx`, a JavaScript value, or a mutable state borrow across a Rust await point.

Do not hold a `RefCell` borrow while invoking JavaScript. JavaScript callbacks may re-enter native operations.

Do not add unconditional Tokio yields, sleeps, or polling loops to the scheduler. Use cooperative scheduling and bounded batches where appropriate.

Preserve microtask checkpoints when batching host tasks.

Recurring timers must not generate an unbounded backlog of completion messages while JavaScript execution is blocked.

Changes to scheduling behavior require correctness tests and benchmarks.

## Native operations

Use the existing `#[op]` procedural macro for native operations.

Synchronous operations may access the `Ctx` and JavaScript values directly.

Asynchronous operations must:

- Return an ordinary Rust future producing a `Result`.
- Use owned Rust arguments.
- Satisfy the scheduler's `Send` and lifetime requirements.
- Perform asynchronous work through Tokio.
- Return Rust-owned results to the event loop.
- Resolve or reject JavaScript promises on the owning runtime thread.

Never move context-bound JavaScript values into Tokio tasks.

Never bypass lifetime or thread-safety restrictions using unsafe code merely to satisfy the compiler.

Use `Persistent` when JavaScript values must survive individual context executions. Restore persistent values only within their owning runtime.

Register native operations through `generate_ops_module!`.

Prefer reusable native operations over separate implementations for each JavaScript API.

## JavaScript built-ins

Implement JavaScript-facing APIs in JavaScript where practical.

Rust should provide native functionality that JavaScript cannot implement efficiently or safely, such as filesystem access, networking, cryptography, and runtime scheduling.

Use the existing primordials module when implementing built-ins.

Capture required intrinsic constructors, functions, and prototype methods before user code executes.

Do not depend on mutable global objects or prototype methods that user code can override.
Use captured static functions such as `ArrayIsArray`, uncurried methods such as
`StringPrototypeSplit`, and captured constructors. Do not read methods from a captured
constructor or its prototype after bootstrap. Avoid implicit array iteration, spread, and
array destructuring for internal data where a user-replaced iterator would run.
Add regression tests that replace affected intrinsics before calling the built-in, including
before its first import when the module is lazy. Restore the intrinsics after the test.

Avoid unnecessary JavaScript wrapper functions and intermediate allocations, particularly in frequently executed APIs.

Prefer shared implementations when Web APIs and Node.js APIs require equivalent functionality.

Do not expose internal native operations directly to userland.

## Module system

Declare extension packages using `extension!`. It generates an `init()` descriptor, a
private native operations module, and a module table through `generate_ops_module!`
and `builtin_modules!`. Core must not depend on extensions or the standard runtime.

Follow the existing namespace syntax:

```rust
builtin_modules! {
    tuki {
        Private "core/ops" => native(CoreOps),
    }

    node {
        "fs" => ts("fs.ts"),
        Strict "test" => ts("test.ts"),
    }
}
```

- Private extension modules require the owning extension or an explicitly granted direct dependent.
- Core intrinsic modules are available to installed extensions. Userland receives no private access.
- Public Node.js modules support bare specifiers unless marked `Strict`.
- Strict modules require their namespace prefix.
- Aliases must resolve to the same canonical module identity.
- Built-in modules should remain lazily loaded unless needed during bootstrap.
- Module resolution must not allow userland code to impersonate trusted module identities.
- Access control must remain effective for cached modules, dynamic imports, and aliases.

Do not duplicate module registration logic outside the existing registry.

The registry belongs to each runtime. Validate duplicate extensions, missing or circular
dependencies, canonical names, aliases, reserved core names, and bootstrap ownership before
initialization. Register all modules before native initializers and synchronous bootstrap
modules execute. Initialize dependencies first, with lexicographic ordering otherwise.
Keep modules without bootstrap entries lazy. Do not install or unload extensions after build.

Extension names own `tuki:<name>/*` and may expose a strict public `tuki:<name>` root module. The `tuki:main` identity remains reserved. Dependencies determine initialization order. Private
cross-extension access also requires the owner to list the requester in `grants`. Use
ownership metadata and canonical identities for access decisions, including cached imports.

Use `tuki_runtime::builder().build()` for the standard API set. `tuki_core::Tuki::builder()`
and `Tuki::new()` construct the minimal engine. Keep compile-time subsystem features distinct
from per-instance extension selection. Selection is not a complete security sandbox.

Native bindings must use the public `ops::spawn` and `scheduling` interfaces rather than
crate-relative event-loop paths. Generated macros must resolve renamed core dependencies.
Each extension owns its private ops module. Do not add API operations to `tuki:core/ops`.

Native state uses `state::with_state` and extension-specific Rust types. Release state guards
before invoking JavaScript. Extract owned Send resources before spawning futures. Retained
JS values use Persistent and must be released before engine destruction, including failed
initialization. State itself need not be Send or Sync. See `apps/website/content/docs/extensions.mdx`.

Keep resolution/canonical identity, source loading, media analysis, transformation,
and LibJS parsing/evaluation separate. Media type is a source language or data
type. Module format describes execution semantics. Derive transpilation needs from
the transformation enum. Recognizing a format must not implicitly enable execution.
CLI entrypoints, embedded source, and imports must share source analysis and transformation.

Ordinary JavaScript must bypass Oxc's transformer. The Oxc parser may read JavaScript only
for format detection, ESM graph checks, and CommonJS export analysis. LibJS always compiles
the original text. Runtime TypeScript is controlled by the default-enabled `typescript` Cargo
feature in core and CLI. Check both default and `--no-default-features` builds when changing
the loader. JavaScript-only executables must not depend on the Oxc transformer, code
generator, or `tuki-transpiler` at runtime. Cargo still uses the transpiler as a host build
dependency for built-ins.

Author core intrinsics in `crates/tuki-core/src/js` and extension modules in each
extension's `js` tree. Register TypeScript with `ts("relative/path.ts")`. Build scripts
call `tuki_transpiler::build::compile_directory` to compile into their own
`OUT_DIR/builtins`. The helper removes stale outputs and watches sources and directories. Do not commit generated JavaScript/maps or add a Node.js/npm/tsc
requirement to the Cargo build. Private native operation declarations belong in `.d.ts`
files and are not executable modules.

Source maps belong to the owning runtime and use canonical module identity. Build stacks
from the structured frames LibJS saves on errors, never by parsing stack strings. Preserve
`Error.prepareStackTrace` CallSites, cached mapping lookups, original/unmapped/native
frames, and correct code point/UTF-16 and zero/one-based positions. Do not add per-instruction instrumentation. Release persistent
mapping intrinsics before destroying the runtime. See `apps/website/content/docs/modules.mdx` for hook limits.

Package resolution uses `oxc_resolver` with separate import and require configurations.
Reuse per-runtime resolver and package-scope caches. Resolve registered built-ins and
check private access before filesystem/package lookup. Package map targets use exact
files. Ordinary import paths must not search extensions or directory indexes.

Filesystem module identities are canonical file URLs. Preserve URL queries and fragments
in identities, but exclude them from filesystem paths. Use `identity.rs` for conversions.
Register source maps under these same identities. Do not add a second ESM evaluation cache.

Use the nearest package type for `.js` and `.ts`. Explicit `.mjs`/`.mts` and `.cjs`/`.cts`
formats take precedence. Untyped sources use Oxc syntax detection. ESM syntax selects ESM.
Otherwise, untyped `node_modules` files and local files that reference CommonJS wrapper
names are CommonJS. Other untyped local sources keep standalone ESM behavior.

Validate JSON import attributes in the loading hook before module record lookup. Parse JSON
with the native JSON parser and expose only its default export. Keep module metadata and
`import.meta.resolve` on the same resolution/access-control path. Standard runtime builders
enable package resolution. Core builders require `.package_resolution(true)` to opt in.
This option is not a filesystem sandbox.

CommonJS modules are declared as synthetic ES modules whose evaluation runs the private
`tuki:core/commonjs` loader. Keep `require.cache` and CommonJS state per runtime. Named
exports follow Node's `cjs-module-lexer` rules and are found without executing code.
`require()` of ESM must check the graph's LibJS module status for top-level await and
linking or evaluating modules before linking. LibJS aborts the process when it links an
evaluating module. ES modules
that use a free `require` get a module-local one through an appended hidden import, never
a global. See `apps/website/content/docs/modules.mdx` for interop rules and limitations.

Keep one module record per canonical identity. LibJS keeps evaluated namespaces and
evaluation errors on those records, so repeated loads reuse them. Do not add probe
modules or a separate result cache, and do not cache cycle errors. Keep the
subprocess tests for evaluating-module graphs. An engine abort must fail only its child.

Private built-ins load other built-ins on first use with `lazyModule()` from
`tuki:core/lazy`. It reuses the synchronous ESM path and settled results behind `require()`.
Do not add another evaluator, cache, or loader. The resolver maps `tuki:core/lazy` to a
provider named after the importer, only for private built-in importers. Authorize lazy
targets with `Registry::resolve` from that importer identity, never from a JavaScript
argument. Public built-ins must not get the loader. Lazy loads check built-in graphs for
top-level await and for built-ins that may still be evaluating before linking. Call getters
only after the importer has finished evaluating, never from module top level. Lazily loaded
modules evaluate after user code, so their top-level code must use only primordials. Defer
a module only when measurements show a startup benefit. See `apps/website/content/docs/extensions.mdx`.

The default stack formatter hides frames from the `tuki:core/commonjs` loader identity and
the native frame they call. Classify frames by CallSite file name, never by function name
or formatted text. Custom `Error.prepareStackTrace` hooks receive every frame.

Remote HTTP imports, YAML execution, ESM native addon loading, asynchronous `module.register()` hooks and runtime TypeScript type checking are unsupported. WebAssembly ES module imports, CommonJS Node-API addons and synchronous `module.registerHooks()` are supported within their documented limits. Preserve private built-in access checks when hooks redirect a request. Do not select JSX or decorator semantics
implicitly. The Oxc API used here does not read tsconfig files. Do not add a separate
configuration/resolution system without a concrete request.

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

## Web IDL

The `webidl` extension owns Web IDL conversions in `tuki:webidl/conversions` and interface
helpers in `tuki:webidl/interfaces`. Web API extensions that use them declare it as a
dependency and need a grant from it. Do not add an IDL parser or binding generator. Call
converters by hand in the order the IDL declares, and keep API-specific logic out of the
extension. Node argument validation stays in the Node extensions and must not use these
converters.

Keep `tuki:webidl/interfaces` small, because bootstrap modules import it. Load
`tuki:webidl/conversions` lazily from APIs that bootstrap, before reading any argument.
Copy functions out of a lazily loaded namespace once instead of reading the namespace on
every call. `DOMException` and `QuotaExceededError` stay in core. See `apps/website/content/docs/webidl.mdx`.

## Events

The `events` extension owns `Event`, `CustomEvent`, `EventTarget`, `AbortController`, and
`AbortSignal` in `tuki:events/interfaces`. Follow the DOM Standard algorithms. There is no
node tree, and the global object is not an `EventTarget`. Do not add Node's `EventEmitter`
here. Listener exceptions are reported by throwing them again from a microtask after the
dispatch. `AbortSignal.timeout()` uses unreferenced core timers through
`scheduling::set_timer_referenced`, so timeout signals never keep a runtime alive. Signals
from `AbortSignal.any()` are weak in their sources unless they have abort listeners or
algorithms. Bootstrap evaluates only the interface shells. Argument conversion, dispatch,
and abort logic live in `tuki:events/algorithms`, which members load through
`tuki:core/lazy` before reading any argument. Future Fetch and Streams extensions use the
helpers exported there through a grant from `events`. See `apps/website/content/docs/events.mdx`.

## Structured cloning

`tuki_core::structured_data` implements HTML structured serialization, adapted from
LibWeb's `structured_serialize` at the pinned Ladybird revision. Do not link LibWeb. The
`structured-clone` extension only converts arguments and defines `structuredClone()`.
Future message channels must reuse the core algorithms instead of adding a public
serialization API. Detect values by internal slots, never by globals or prototypes.
Core registers the `DOMException` interfaces at bootstrap for cloning and for
`DataCloneError`. Within `structuredClone()`, buffer transfers move data blocks without copying and detach nothing when validation or serialization fails. Worker messaging uses a separate thread-safe representation. It copies transferred ArrayBuffers before detaching the originals and moves MessagePort endpoints between runtimes. See `apps/website/content/docs/structured-clone.mdx`.

## Cryptography

The `crypto` extension owns native crypto operations and Web Crypto.
It must not depend on `node`. `node:crypto` is the separate `node-crypto` extension in
`tuki-node`, which uses the private crypto operations through a grant. The standard runtime
installs it only when both features are enabled. Web IDL conversions come from the
`webidl` extension.

Bootstrap evaluates only `tuki:crypto/interfaces`. `tuki:crypto/random` and
`tuki:crypto/algorithms` load through `tuki:core/lazy` on first use. Interface methods must
load them before reading any argument so first calls keep the specified conversion order,
exceptions, and rejections. Applications that never call `SubtleCrypto` must not compile
the algorithms.

Use maintained RustCrypto crates and the operating system CSPRNG through `getrandom`. Do not
implement algorithms manually or fall back to weaker randomness. Compare secrets in
constant time. Wrap native secret copies in `zeroize` types. Validate KDF parameters
before calling crates that can panic or allocate infallibly.

Inputs up to 16 KiB are processed inline and settle from the event loop. Larger inputs and
all KDF work run on the blocking pool behind the per-runtime job limit. Copy inputs into
owned buffers before spawning. Match Node 24 validation order, error classes, and codes.
Do not claim FIPS compliance or OpenSSL behavior. See `apps/website/content/docs/crypto.mdx`.

## Error handling

Use `TukiError` for runtime-level errors and `tuki_core::values::Result` for native operations and other JavaScript-facing code.

Retrieve JavaScript exceptions before leaving their owning context.

Preserve exception messages and stack traces where possible.

Use appropriate JavaScript error types, including `TypeError`, `RangeError`, and `Error`.

Asynchronous failures should reject their corresponding promises instead of terminating the runtime unnecessarily.

Do not use `unwrap()`, `expect()`, `panic!()`, or `unreachable!()` for recoverable runtime errors.

User-provided input must not cause Rust panics.

## Security and isolation

Treat JavaScript code as potentially untrusted.

- Keep native capabilities under runtime control.
- Do not expose private modules through public re-exports.
- Do not expose unrestricted native pointers or memory.
- Validate inputs before performing native operations.
- Avoid unsafe Rust unless necessary for engine integration.
- Document safety invariants for every unsafe implementation.
- Do not treat LibJS alone as a hardened security boundary.
- Design new APIs so permissions, execution limits, and resource limits can be introduced without major architectural changes.

Node-API support, unrestricted native extensions, and other privileged functionality must remain explicit opt-in features if implemented.

## Performance

Startup latency and memory consumption are important project characteristics.

Avoid eagerly initializing APIs that may never be used. Avoid unnecessary allocations, cloning, locking, and dynamic dispatch.

Pay particular attention to:

- Context entry overhead.
- JavaScript callback allocations.
- Persistent value retention.
- Native-to-JavaScript conversions.
- Event loop dispatch overhead.
- Cross-thread communication.
- Garbage collection pressure.
- Runtime initialization.
- Unnecessary copies of binary data.

Do not optimize based solely on assumptions. Measure the existing implementation, make an isolated change, and measure again.

Do not sacrifice correctness or API compatibility for benchmark results.

Compare optimized release binaries directly. Do not benchmark through `cargo run`.

Example:

```bash
cargo build -p tuki-cli --release

hyperfine --warmup 5 \
  'node examples/bench/immediate-batch.js' \
  './target/release/tuki examples/bench/immediate-batch.js'
```

Do not claim general superiority over another runtime based on a narrow microbenchmark.

## Testing

New public JavaScript API behavior should be tested through standalone JavaScript
conformance tests by default. Use Rust tests when verifying native implementation
details, engine integration, embedding contracts, or behavior that cannot be exercised
through a standalone runtime process. Tests should specify Tuki's observable behavior
rather than depend on LibJS implementation details.

Run `pnpm test:runtime` for public behavior, `pnpm test:harness` for runner reliability,
and `cargo test --workspace` for Rust contracts. Use `pnpm test:differential` for the
pinned Node comparison and `pnpm test:wpt` for the separate upstream subset. Install
the pinned npm fixtures with `pnpm test:npm:install` before `pnpm test:npm`.
See `apps/website/content/docs/runtime-testing.mdx` and `tests/migration-inventory.json`.

For asynchronous APIs, also test:

- Concurrent operations.
- Top-level await.
- Operations that are not explicitly awaited.
- Runtime termination.
- Callback re-entry.
- Cancellation during execution.
- Microtask ordering.
- Multiple independent runtime instances where applicable.

When implementing Node.js compatibility, use differential tests against Node.js where practical.

`.github/workflows/ci.yml` runs these checks on Linux x86-64 and macOS in debug and
release, with and without TypeScript, plus the minimal core, single extensions, Node
differential tests, and the npm suite. Every job prepares the compiler and archive cache through
`.github/actions/libjs`. Windows x86-64 jobs use clang-cl and the Windows SDK with JIT enabled. Keep benchmarks out of CI. Gate platform-specific
tests with `cfg` and a comment explaining why.

Run the relevant checks before completing changes:

```bash
cargo fmt --all
cargo check --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

For performance-sensitive changes, also build and test the release binary.

## Dependencies and platform support

When adding dependencies, consider their impact on executable size and startup latency.

Keep platform-specific functionality isolated. Preserve compatibility across macOS, Linux, and Windows where practical.

## Tooling and formatting

Use pnpm for JavaScript tooling and dependency management. Keep workspace configuration in
`pnpm-workspace.yaml`, even while the root tooling package is the only package.

Run `pnpm format` to apply Oxfmt and `cargo fmt --all`. Run `pnpm format:check` to check both.
Run `pnpm typecheck` when changing built-in TypeScript or native operation declarations.
The root `tsconfig.json` maps runtime module names to source files for editor checking.
Keep these mappings aligned with registered modules and aliases. Include native `.d.ts`
files in the project instead of adding untyped wildcard module declarations. Editor
configuration does not change runtime resolution or private module access.
Oxfmt configuration lives in `.oxfmtrc.json`. Do not introduce another formatting dependency
without authorization.

Use multiline formatting for JavaScript and TypeScript function bodies containing multiple statements. Use trailing commas in multiline structures.

JavaScript embedded in Rust test strings still needs manual formatting and logical spacing.
Oxfmt does not discover those snippets. Preserve intentionally malformed parser inputs.

`AGENTS.md`, Cargo manifests, and generated lockfiles are outside Oxfmt's scope.
Generated artifacts and intentionally malformed parser test inputs are exempt from source readability requirements.
