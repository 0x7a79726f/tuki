# Tuki

Tuki is a lightweight, embeddable JavaScript and TypeScript runtime written in Rust, powered by QuickJS through `rquickjs` and Tokio.

The project prioritizes low startup latency, low memory consumption, predictable execution, embeddability, and standards compliance.

## Project structure

- `crates/tuki-core`: Engine lifecycle, event loop, module pipeline, extension registry, native state, source maps, primordials, and microtasks.
- `crates/tuki-runtime`: Standard runtime builder and Cargo feature selection.
- `extensions/{console,crypto,encoding,timers,fs,node}`: Statically linked API implementations and their TypeScript sources.
- `tests/extension-fixture`: External extension using a renamed core dependency.
- `crates/tuki-cli`: Standalone command-line interface.
- `crates/tuki-macros`: Procedural macros for native operations and built-in module registration.
- `crates/tuki-transpiler`: Internal Oxc integration shared by runtime TypeScript and Cargo build-time compilation.
- `examples`: Executable examples and benchmarks.

Inspect the existing implementation before making architectural changes.

## General principles

- Keep implementations simple, explicit, and maintainable.
- Prefer standard library functionality over additional dependencies.
- Do not introduce abstractions without a concrete need.
- Do not introduce unnecessary allocations, cloning, locking, or dynamic dispatch.
- Do not implement speculative features outside the requested scope.
- Do not perform unrelated refactors.
- Avoid placeholder implementations, unnecessary TODO comments, and incomplete APIs.
- Comments should explain why something is necessary, not restate what the code does.
- Preserve existing naming conventions and project structure.
- Do not publish packages or crates without explicit authorization.

## API compatibility

Implement APIs in the following order of preference:

1. Web Standard APIs, following WHATWG, ECMAScript, and WinterTC specifications.
2. Node.js compatibility APIs.
3. Tuki-specific APIs where no suitable standard exists.

When implementing a standard API, consult its actual specification or reference implementation. Do not invent behavior based on assumptions.

For Node.js compatibility, compare behavior against Node.js itself, including argument validation, return types, error handling, and edge cases.

Do not claim full compatibility when only a subset of an API is implemented.

Avoid introducing Tuki-specific public APIs when an equivalent standard API exists.

## Runtime architecture

- QuickJS is responsible for JavaScript execution and promise jobs.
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
- Release retained callbacks and promise handlers before destroying the QuickJS runtime.

Do not hold a QuickJS context, runtime lock, or mutable state borrow across a Rust await point.

Do not hold a `RefCell` borrow while invoking JavaScript. JavaScript callbacks may re-enter native operations.

Do not add unconditional Tokio yields, sleeps, or polling loops to the scheduler. Use cooperative scheduling and bounded batches where appropriate.

Preserve microtask checkpoints when batching host tasks.

Recurring timers must not generate an unbounded backlog of completion messages while JavaScript execution is blocked.

Changes to scheduling behavior require correctness tests and benchmarks.

## Native operations

Use the existing `#[op]` procedural macro for native operations.

Synchronous operations may access the QuickJS context and JavaScript values directly.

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

Extension names own `tuki:<name>/*`. Dependencies determine initialization order. Private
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
initialization. State itself need not be Send or Sync. See `docs/extensions.md`.

Keep resolution/canonical identity, source loading, media analysis, transformation,
and QuickJS declaration/evaluation separate. Media type is a source language or data
type. Module format describes execution semantics. Derive transpilation needs from
the transformation enum. Recognizing a format must not implicitly enable execution.
CLI entrypoints, embedded source, and imports must share source analysis and transformation.

Ordinary JavaScript must bypass Oxc's transformer. The Oxc parser may read JavaScript only
for format detection, ESM graph checks, and CommonJS export analysis. QuickJS always compiles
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

Source maps belong to the owning runtime and use canonical module identity. Preserve
structured QuickJS CallSite remapping through the native `Error.prepareStackTrace` hook,
cached mapping lookups, original/unmapped/native frames, and correct byte/UTF-16 and
zero/one-based positions. Do not add per-instruction instrumentation. Release persistent
mapping intrinsics before destroying the runtime. See `docs/modules.md` for hook limits.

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

Validate JSON import attributes in the resolver before QuickJS cache lookup. Parse JSON
with the native JSON parser and expose only its default export. Keep module metadata and
`import.meta.resolve` on the same resolution/access-control path. Standard runtime builders
enable package resolution. Core builders require `.package_resolution(true)` to opt in.
This option is not a filesystem sandbox.

CommonJS modules are declared as synthetic ES modules whose evaluation runs the private
`tuki:core/commonjs` loader. Keep `require.cache` and CommonJS state per runtime. Named
exports follow Node's `cjs-module-lexer` rules and are found without executing code.
`require()` of ESM must check the new graph for top-level await and evaluating modules
before linking. QuickJS aborts the process when it links an evaluating module. ES modules
that use a free `require` get a module-local one through an appended hidden import, never
a global. See `docs/modules.md` for interop rules and limitations.

Each first synchronous `require()` of ESM declares a probe module that QuickJS keeps until
the runtime is dropped. Keep settled namespaces, evaluation errors, and top-level await
rejections per runtime so repeated loads reuse them. Do not cache cycle errors. Keep the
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
a module only when measurements show a startup benefit. See `docs/extensions.md`.

The default stack formatter hides frames from the `tuki:core/commonjs` loader identity and
the native frame they call. Classify frames by CallSite file name, never by function name
or formatted text. Custom `Error.prepareStackTrace` hooks receive every frame.

HTTP imports, YAML/WebAssembly execution, native addons, Node-API, loader hooks, and runtime
TypeScript type checking are not supported. Do not select JSX or decorator semantics
implicitly. The Oxc API used here does not read tsconfig files. Do not add a separate
configuration/resolution system without a concrete request.

## Node process model

The `node` extension defines lazy `Buffer` and `process` accessors that match Node's
descriptors. The globals and `node:buffer`/`node:process` imports and requires must share
one object. Minimal runtimes define neither global.

Process metadata comes from `ProcessConfig` builder state. Core and extensions must not read
the host arguments or environment. The CLI copies them into the configuration. Each runtime
owns its `process.env`. Color decisions also use this environment.

`process.nextTick` uses the event loop's tick queue through `scheduling::queue_tick`. A
checkpoint runs ticks and promise jobs until both are empty. CommonJS entrypoints run ticks
first. ESM entrypoints drain promise jobs first. Compare ordering changes with Node 24.

`process.exit()` uses `termination::request_exit`. It throws an uncatchable QuickJS error and
the event loop stops before more ticks, jobs, or host callbacks run. Embedders receive
`TukiError::Exit`. Only the CLI calls `std::process::exit`. `process.version` and
`process.versions` report Tuki, its build commit as `tukiCommitHash`, and QuickJS. Never
claim Node or V8 versions or V8 heap statistics. See `docs/node-compat.md`.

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
`docs/builds.md`.

## Cryptography

The `crypto` extension owns native crypto operations, Web IDL conversions, and Web Crypto.
It must not depend on `node`. `node:crypto` is the separate `node-crypto` extension in
`tuki-node`, which uses the private crypto operations through a grant. The standard runtime
installs it only when both features are enabled. Keep Web IDL conversion code in
`tuki:crypto/webidl`, free of algorithm logic.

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
Do not claim FIPS compliance or OpenSSL behavior. See `docs/crypto.md`.

## Error handling

Use `TukiError` for runtime-level errors and `rquickjs::Result` where required by QuickJS interfaces.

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
- Do not treat QuickJS alone as a hardened security boundary.
- Design new APIs so permissions, execution limits, and resource limits can be introduced without major architectural changes.

Node-API support, unrestricted native extensions, and other privileged functionality must remain explicit opt-in features if implemented.

## Performance

Startup latency and memory consumption are important project characteristics.

Avoid sacrificing these characteristics by eagerly initializing APIs that may never be used.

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
rather than depend on QuickJS implementation details.

Run `pnpm test:runtime` for public behavior, `pnpm test:harness` for runner reliability,
and `cargo test --workspace` for Rust contracts. Use `pnpm test:differential` for the
pinned Node comparison and `pnpm test:wpt` for the separate upstream subset. Install
the pinned npm fixtures with `pnpm test:npm:install` before `pnpm test:npm`.
See `docs/runtime-testing.md` and `tests/migration-inventory.json`.

Every new feature or bug fix should include regression tests.

Test normal behavior, invalid inputs, cancellation, error propagation, and relevant edge cases.

For asynchronous APIs, also test:

- Concurrent operations.
- Top-level await.
- Operations that are not explicitly awaited.
- Runtime termination.
- Callback re-entry.
- Cancellation during execution.
- Microtask ordering.
- Multiple independent runtime instances where applicable.

Examples are useful for manual verification but do not replace automated tests.

When implementing Node.js compatibility, use differential tests against Node.js where practical.

`.github/workflows/ci.yml` runs these checks on Linux, macOS, and Windows in debug and
release, with and without TypeScript, plus the minimal core, single extensions, Node
differential tests, and the npm suite. Keep benchmarks out of CI. Gate platform-specific
tests with `cfg` and a comment explaining why.

Run the relevant checks before completing changes:

```bash
cargo fmt --all
cargo check --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

For performance-sensitive changes, also build and test the release binary.

Do not suppress compiler warnings or Clippy diagnostics simply to make checks pass.

## Dependencies

Before adding a dependency, check whether:

- The standard library already provides the functionality.
- An existing dependency can provide it.
- The dependency materially reduces implementation complexity.
- Its impact on binary size, startup latency, security, and maintenance is acceptable.

Keep platform-specific functionality isolated. Preserve compatibility across macOS, Linux, and Windows where practical.

## Working on this repository

Before making changes:

1. Read the relevant source files.
2. Understand the existing architecture and invariants.
3. Identify the smallest complete implementation.
4. Implement the feature and regression tests.
5. Run the relevant validation commands.

When reporting completed work, include:

- What changed.
- Any relevant architectural decisions.
- Tests and benchmarks actually executed.
- Known limitations or compatibility differences.

Do not claim that tests pass unless they were executed successfully.

Do not commit, push, publish, or create releases unless explicitly requested.

Preserve the user's architectural decisions. When a requested implementation conflicts with runtime safety, correctness, or existing architecture, explain the conflict rather than silently changing the design.

## Code readability and formatting

Write code for humans to read and maintain. Conciseness must not come at the expense of readability.

These requirements apply to all source files, including tests, fixtures, examples, benchmarks, scripts, and build tooling.

- Use consistent indentation and conventional formatting.
- Include spaces around operators, assignments, and arrow functions.
- Include spaces after commas and between named imports.
- Use blank lines to separate logically distinct operations.
- Keep one statement per line.
- Prefer a maximum line length of 100 characters. Wrap longer expressions naturally.
- Expand complex callbacks, conditional expressions, object literals, arrays, and function calls across multiple lines.
- Use descriptive variable and function names.
- Extract repeated or complicated operations into named helper functions where appropriate.
- Avoid deeply nested inline callbacks and chained ternary expressions.
- Do not compress code to reduce line count or token usage.
- Do not manually minify source code, including test fixtures.
- Do not sacrifice readability merely because a file is used exclusively for automated testing.

### JavaScript and TypeScript

Avoid compressed implementations such as:

```ts
async function record(name, operation) {
  let result;
  try {
    result = { value: snapshot(await operation()) };
  } catch (error) {
    result = { error: error.name };
  }
  console.log(JSON.stringify({ name, result }));
}
```

Instead, write:

```ts
async function record(name, operation) {
  let result;

  try {
    result = { value: snapshot(await operation()) };
  } catch (error) {
    result = { error: error.name };
  }

  console.log(JSON.stringify({ name, result }));
}
```

Short, simple expressions may remain on a single line. Function bodies containing multiple statements must use multiline formatting.

Prefer:

```ts
await record(`promise-write:${encoding}:${text}`, async () => {
  await write(filename, text, { encoding });

  return read(filename);
});
```

Over:

```ts
await record(`promise-write:${encoding}:${text}`, async () => {
  await write(filename, text, { encoding });
  return read(filename);
});
```

Format imports, argument lists, and object literals consistently. Use trailing commas in multiline structures.

### Test readability

Tests are first-class source code and must follow the same readability standards as production code.

- Separate test setup, execution, and assertions with blank lines.
- Prefer named test cases over unexplained sequences of values.
- Extract complex test inputs into descriptive variables.
- Keep test failures easy to diagnose.
- Avoid large inline expressions that obscure the behavior being tested.
- Preserve meaningful test coverage when refactoring fixtures.
- Do not duplicate complex setup logic unnecessarily.

### Formatting tools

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

JavaScript embedded in Rust test strings still needs manual formatting and logical spacing;
Oxfmt does not discover those snippets. Preserve intentionally malformed parser inputs.

`AGENTS.md` is excluded from automatic formatting to preserve its contrasting code examples.
Cargo manifests and generated lockfiles are also outside Oxfmt's scope.

Formatting tools establish a minimum standard. Passing a formatter does not excuse poorly structured or unnecessarily complicated code.

Generated artifacts and intentionally malformed parser test inputs are exempt from these requirements.

## Writing style and documentation

Write natural, concise prose that resembles documentation maintained by software engineers.

These rules apply to documentation, README files, code comments, docstrings, error messages, commit messages, and pull request descriptions.

### Punctuation and sentence structure

- Do not use em dashes or en dashes as sentence punctuation.
- Do not replace em dashes with semicolons, colons, parentheses, or standalone hyphens.
- Prefer separate sentences when communicating distinct ideas.
- Use semicolons sparingly and only when they genuinely improve readability.
- Avoid long sentences containing multiple independent clauses.
- Use straight quotation marks and apostrophes.

Rewrite the sentence rather than mechanically replacing its punctuation.

Bad:

> Use pnpm for JavaScript development tooling. The pnpm workspace currently contains only the private root tooling package; the Rust crates remain in the Cargo workspace.

Good:

> Use pnpm for JavaScript tooling. The pnpm workspace currently contains only the private root package. Rust crates are managed by Cargo.

### Language

- Use plain, direct language.
- Prefer familiar technical terminology over elaborate descriptions.
- Avoid promotional language, exaggerated claims, and unnecessary adjectives.
- Avoid generic AI-associated vocabulary such as "leverage", "seamless", "robust", "streamline", "comprehensive", and "facilitate" when simpler words communicate the same meaning.
- Avoid phrases such as "It is important to note", "This ensures that", and "In order to".
- Do not use repetitive sentence structures or forced groups of three.
- Prefer active voice.
- Do not repeat information that is already apparent from the surrounding context.
- Explain actual behavior rather than describing it with vague positive adjectives.

### Code comments

Comments should explain intent, constraints, trade-offs, or behavior that is not immediately apparent from the implementation.

Bad:

```rust
// Retrieve the runtime state to facilitate asynchronous execution.
let state = Self::get_state(ctx)?;
```

Good:

```rust
// Release the state borrow before invoking JavaScript.
```

Do not add comments that merely translate code into English. Avoid decorative section separators, excessive headings, and tutorial-style explanations inside implementation files.

Keep safety comments precise. Explain the invariants that make an unsafe operation sound.

### Documentation

Write documentation for developers who already understand programming.

- Lead with the relevant information.
- Use sentence case for headings.
- Prefer short paragraphs over unnecessarily nested lists.
- Use code examples when they communicate behavior better than prose.
- Avoid excessive bold formatting, decorative emojis, badges, and callouts.
- Do not append generic summaries that repeat the preceding content.
- Describe limitations directly without defensive or promotional wording.

Documentation should feel like part of a maintained open-source project, not a generated technical report.

### Final review

Before completing a change, review newly written prose.

Remove unnecessary punctuation, awkward phrasing, redundant explanations, and formulaic language. Read sentences as complete thoughts rather than treating punctuation restrictions as character replacement rules.

Preserve accuracy and technical detail while making the writing natural.

Do not rewrite unrelated existing documentation unless requested.
