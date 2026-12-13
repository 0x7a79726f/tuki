# Extensions and runtime construction

`tuki-core` provides the engine, module pipeline, source maps, microtasks, rejection
tracking, and host scheduling. It has no dependency on an API extension or on
`tuki-runtime`. The standard runtime assembles statically linked extensions.

```rust
// The standard API set selected by Cargo features.
let mut runtime = tuki_runtime::builder().build()?;

// An engine with microtasks and no standard API extensions.
let mut minimal = tuki_core::Tuki::builder().build()?;

// A different selection for one instance.
let mut timers = tuki_core::Tuki::builder()
    .extension(tuki_timers::init())
    .build()?;
```

Both builders return the same core `Tuki` type. Execution methods and their error
results are unchanged. Construct and drive runtimes on their owning thread. Native
asynchronous work requires an active Tokio runtime. Core enables Tokio task, sync,
and time support. Extensions and applications enable any additional Tokio subsystems
they use. Filesystem support enables Tokio's filesystem feature in its own crate.

## Workspace and dependencies

| Crate                   | Responsibility                                                                     | Required extensions            |
| ----------------------- | ---------------------------------------------------------------------------------- | ------------------------------ |
| `tuki-core`             | LibJS, lifecycle, event loop, modules, state, source maps, primordials, microtasks | None                           |
| `tuki-runtime`          | Standard builder and feature selection                                             | Selected by features           |
| `tuki-console`          | Console globals and `node:console`                                                 | `node`                         |
| `tuki-webidl`           | Shared Web IDL conversions and interface helpers                                   | None                           |
| `tuki-crypto`           | Randomness, digests, HMAC, PBKDF2, scrypt, and Web Crypto                          | `webidl`                       |
| `tuki-encoding`         | Web encoding, Base64, and shared native codecs                                     | `webidl`                       |
| `tuki-events`           | `Event`, `EventTarget`, `CustomEvent`, `AbortController`, and `AbortSignal`        | `webidl`                       |
| `tuki-structured-clone` | `structuredClone()`, using core's structured serialization                         | `webidl`                       |
| `tuki-timers`           | Timer globals, `node:timers`, and promise timers                                   | None                           |
| `tuki-url`              | `URL`, `URLSearchParams`, `URLPattern`, and shared native IDNA                     | `webidl`                       |
| `tuki-fs`               | Filesystem operations and `node:fs` modules                                        | `node`, `encoding`, `node-url` |
| `tuki-node`             | Buffer, `node:util`, and formatting defaults                                       | `encoding`                     |

The extensions live in
`extensions/{console,crypto,encoding,events,structured-clone,timers,fs,node,url,webidl}`. Each owns its
TypeScript sources, build script, and native operations. Their Rust dependencies
point toward core. Encoding owns the reusable codecs, including distinct WHATWG
and Node behavior. Core owns only the binary interop needed to transfer owned
bytes and borrow rooted typed-array views across native calls.

Web Crypto, Encoding, events, URLs, and `structuredClone()` convert arguments with the shared
[Web IDL extension](webidl.md).
Node APIs keep their own validation. Console uses the existing Node inspection implementation. Filesystem wrappers use
Buffer and encoding helpers. Those dependencies are explicit rather than duplicated.
Node's initializer preserves the `Tuki.noColor` global and environment behavior.
Timer operations delegate to core scheduling without changing dispatch or checkpoints.

`tuki-node` also exports `tuki_node::crypto::init()`, the `node-crypto` extension. It
depends on `crypto`, `encoding`, and `node` and provides `node:crypto`. The standard
runtime installs it when both the `crypto` and `node` Cargo features are enabled, so
neither `crypto` nor `node` depends on the other. See [cryptography](crypto.md).

## Registration and access

An `Extension` is an ordinary descriptor containing static module tables, a name,
dependencies, private-access grants, bootstrap identities, and an optional native
initializer. `extension!` generates that descriptor's `init()` function, its native
ops module, and module registrations using the existing macros.

Construction validates all descriptors before creating the engine. Duplicate names,
missing dependencies, cycles, conflicting modules or aliases, reserved core names,
and invalid bootstrap references return errors. Dependencies initialize first.
Names sort lexicographically when dependencies do not constrain their order.

All modules are registered before initialization starts. For each extension, the
native initializer runs before its bootstrap modules. Bootstrap modules must belong
to that extension and settle synchronously. Asynchronous application work starts
when the constructed runtime executes its entrypoint. Modules without a bootstrap
stay unevaluated until imported. Bootstrap imports use the runtime's module records,
including modules imported earlier by another bootstrap. Installation and unloading after construction are
not supported.

Private modules are accessible to their owner. Another extension can import them
only if it declares a direct dependency and the owner lists it in `grants`. Core
intrinsics are available to installed extensions. User modules receive no private
access, including through aliases, dynamic imports, cached modules, or filenames
that resemble built-ins. Access uses registry ownership and canonical identities.

Public Node modules retain bare aliases. Strict modules require their namespace.
An explicit alias uses `as "alias"` after the module source declaration. Bootstrap
lists use canonical names. Filesystem-shaped identities and drive-letter namespaces cannot be registered.
`tuki:core/*` is reserved, and an extension can register
`tuki:` modules only under `tuki:<its-name>/`.

Selecting extensions controls which native APIs and built-in modules are installed.
It is not a complete security sandbox. Filesystem source loading remains part of
core, and LibJS execution/resource limits remain outside this change.

## Lazy built-in modules

A private built-in can defer another built-in until it is first used:

```ts
import { lazyModule } from 'tuki:core/lazy';

type Algorithms = typeof import('tuki:crypto/algorithms');

const loadAlgorithms = lazyModule<Algorithms>('tuki:crypto/algorithms');
let algorithms: Algorithms | undefined;

export function digest(data: BufferSource) {
    algorithms ??= loadAlgorithms();

    return algorithms.digest(data);
}
```

`lazyModule()` checks access when it is called and returns a getter. The first getter call
loads, links, and evaluates the target graph synchronously, then returns its namespace.
Later calls return the same namespace object without resolving the name again. Bindings
stay live because it is the module namespace, not a copy. Each runtime evaluates the
module at most once. Evaluation errors are kept and rethrown as the same error object.

The getter uses the synchronous ESM machinery behind `require()`, including the
runtime's module records and the results LibJS keeps for evaluated modules. No second
cache or evaluator exists, and it never runs the event loop. Before linking, Tuki reads
the LibJS evaluation status of the loaded graph. A graph containing unevaluated top-level
await throws `ERR_LAZY_MODULE_ASYNC` before any of its modules run. A graph containing a
module that is still linking or evaluating throws `ERR_LAZY_MODULE_CYCLE`, which covers a
getter called from its own target's top level and longer cycles through other built-ins.

Authorization comes from the importing module's identity, never from an argument.
`tuki:core/lazy` is not a registered module. The resolver gives each private built-in
importer its own provider, and the provider learns the importer from its own name. Only
the resolver can produce that name, and userland imports of any unregistered `tuki:` name
fail. The target must be a module the importer could import statically: its own
extension's modules, public modules, core intrinsics, or a private module whose owner
grants access to an extension the importer depends on. A denied target throws
`ERR_ACCESS_DENIED`, and an unknown one throws `ERR_UNKNOWN_BUILTIN_MODULE`. These checks
use the registry, so a module that already has a record is still denied to userland.

Public built-ins cannot import `tuki:core/lazy`. A public module could otherwise hand the
loader to userland by re-exporting it. Keep getters inside private modules, and export
results or wrapper functions instead.

Conventions for extension authors:

- Defer a module only when measurements show its compile and evaluation cost matters at
  startup. Small modules cost more in getter calls and indirection than they save.
- Call getters from functions that run after the importer finishes evaluating, never from
  module top level.
- Keep the namespace in a module variable, as above, when the call path is hot. A repeated
  getter call allocates nothing, but it still costs a native call and a lookup, which
  measured about 750 instructions per call.
- A lazily loaded module evaluates after user code has run. Its top-level code must only
  use captured primordials, like any other built-in function body.
- Keep argument conversion and validation in the order the specification requires. If a
  check must run before observable reads, either keep it in the eager module or call the
  getter before the first read, as Web Crypto does.

## External extension example

The complete, compiled fixture in `tests/extension-fixture` uses a renamed core
dependency without private core imports. It covers sync and async operations,
TypeScript, native state, private aliases, bootstrap, and installation. The following
smaller extension uses the same interface.

Create `Cargo.toml`:

```toml
[package]
name = "counter-extension"
version = "0.1.0"
edition = "2024"

[dependencies]
engine = { package = "tuki-core", path = "/path/to/tuki/crates/tuki-core", default-features = false }
tokio = { version = "1", features = ["rt"] }

[build-dependencies]
tuki-transpiler = { path = "/path/to/tuki/crates/tuki-transpiler" }
```

Create `build.rs`:

```rust
fn main() -> Result<(), Box<dyn std::error::Error>> {
    tuki_transpiler::build::compile_directory("js")
}
```

Create `src/lib.rs`:

```rust
use engine::{
    extension, op,
    state::with_state,
    values::{self, Ctx},
};

struct Counter(u32);

fn initialize(ctx: Ctx<'_>) -> values::Result<()> {
    with_state(ctx, |state| {
        state.insert(Counter(0))?;

        Ok(())
    })
}

#[op]
fn next(ctx: Ctx<'_>) -> values::Result<u32> {
    with_state(ctx, |state| {
        let mut counter = state.get_mut::<Counter>()?;
        counter.0 = counter.0.saturating_add(1);

        Ok(counter.0)
    })
}

#[op]
async fn later(value: u32) -> Result<u32, String> {
    tokio::task::yield_now().await;

    Ok(value)
}

extension! {
    name = "counter",
    ops = [next, later],
    modules = {
        counter { "mod" => ts("mod.ts") as "counter" }
    },
    state = initialize,
}
```

Create `js/mod.ts`:

```ts
import * as ops from 'tuki:counter/ops';

export function next(): number {
    return ops.next();
}

export function later(value: number): Promise<number> {
    return ops.later(value);
}
```

Install it in an application that depends on core and this crate:

```rust
let mut runtime = tuki_core::Tuki::builder()
    .extension(counter_extension::init())
    .build()?;

runtime.execute_main(
    "import { next, later } from 'counter'; await later(next());",
    None,
).await?;
```

Add `bootstrap = ["counter:mod"]` only when the module must execute during
construction. Add `dependencies = ["other"]` for initialization ordering. An owner
can add `grants = ["consumer"]` to authorize a dependent extension's private imports.
Native operations are always registered in the owner's private `tuki:<name>/ops`.
Do not re-export that module or its raw operation bindings to userland.

## Native state and operations

`with_state(ctx, |state| ...)` provides typed state through Rust type identities.
Use an extension-specific struct to avoid collisions with another extension's state.
`insert` returns a replaced value, `get` and `get_mut` return checked borrow guards,
and `remove` returns an owned optional value. Missing required state and conflicting
borrows return errors. State does not need to implement `Send` or `Sync`.

`RuntimeBuilder::state(value)` supplies initial application resources before
extension initializers run. Each runtime owns independent storage. Retained
JavaScript values must use `Persistent` and belong to that runtime. Host state is
destroyed before source-map handles, scheduled handlers, and the LibJS VM, including
when initialization fails. Value wrappers root their cells even in Rust containers.
They implement `Clone` rather than `Copy`. `Persistent::restore` rejects another runtime
or a dropped runtime, and persistent handles can safely outlive their runtime. Exceptions
use the same revocable root ownership.

Release state guards before calling JavaScript. For asynchronous work, extract
owned thread-safe resources before creating the future. A synchronous operation
can clone an `Arc` from state and call `engine::ops::spawn(ctx, future)`. The ordinary
`#[op] async fn` form accepts owned arguments and returns a `Send + 'static` Rust
future producing `Result`. Context-bound values never enter Tokio tasks. Results
and failures settle promises on the owning runtime thread.

Generated macros resolve the core package through Cargo metadata, including renamed
dependencies. They reference core's public `values` module and scheduling entry
point. Extension authors do not need access to event-loop internals. Timer bindings
use `tuki_core::scheduling`; the timer mechanism itself remains in core.

## Build features and source maps

`tuki-runtime` defaults to `standard` and `typescript`. `standard` selects every
extension. The `console`, `crypto`, `encoding`, `events`, `structured-clone`, `timers`,
`fs`, and `node` features control
subsystems and enable their declared dependencies. These features determine linked
code. The core builder determines installed extensions for an individual instance.

The CLI always selects `standard`. Its optional default-enabled `typescript` feature
forwards runtime transpilation through `tuki-runtime`. Build a JavaScript-only CLI
with `cargo build -p tuki-cli --release --no-default-features`. For a smaller embedding,
depend on core or select runtime features with `default-features = false`.

Each package's build script compiles its own TypeScript into `OUT_DIR/builtins`.
The shared transpiler helper watches source files and directories, skips `.d.ts`,
removes stale outputs, and emits JavaScript plus maps. Original source locations
use build-time source paths. Nothing requires Node.js, pnpm, or tsc to build.
Runtime TypeScript can be disabled without affecting TypeScript-authored extensions.

Native source mapping remains per runtime and uses canonical module identities.
Extension maps use the same cached structured-frame mapping as user TypeScript.
`Error.stackTraceLimit` and `Error.prepareStackTrace` overrides apply to them too. See
[module loading](modules.md).

## Rust embedding changes

- `tuki_core::Tuki::new()` now constructs the minimal engine. This is also true of
  the core type re-exported by `tuki-runtime`. Use `tuki_runtime::builder().build()`
  to retain the previous standard API set.
- The old centralized `get_builtin`/`resolve_builtin` helpers and resolver/loader
  constructors were replaced by registry construction through the runtime builder.
- Encoding implementation types moved from core to `tuki-encoding`. Native API
  bindings moved to their owning extension crates. Private JS identities changed
  from `tuki:core/*` to owner namespaces. Public module names and aliases did not change.

- `tuki_runtime::ProcessConfig` (from `tuki_node`) supplies `process.argv`, `argv0`,
  `execArgv`, `execPath`, and `env` through `RuntimeBuilder::state`. Embedded runtimes
  default to empty values instead of inheriting the host process.
- `TukiError::Exit(code)` reports `process.exit()`. `Tuki::exit_code()` returns
  `process.exitCode` after normal completion. `tuki_core::termination`, `tuki_core::engine`,
  and `tuki_core::scheduling::queue_tick` are the core interfaces behind them. See
  [Node.js process support](node-compat.md).

- `tuki_core::version::{version, commit_hash}` report the Tuki version and the build's Git
  commit. `tuki_runtime::version` re-exports them. See [builds and diagnostics](builds.md).
- `js()` built-ins are declared through `module_loader::source::declare_builtin_script`,
  which records their source for lazy loading checks and installs `import.meta` handling
  through the same path as `ts()` built-ins.
- `tuki_transpiler::build::emit_commit_hash` is the build script helper behind the commit
  metadata.

- The engine is LibJS instead of QuickJS, and the `rquickjs` re-export is gone. Native code
  uses `tuki_core::values`: `Ctx` is a copyable handle passed by value, values carry the
  `'js` lifetime of the call that produced them, and `Persistent` holds a value across
  calls. Extension initializers and built-in module loaders take `Ctx<'_>` by value. See
  [the JavaScript engine](libjs.md).

There is no dynamic extension loading, runtime unloading, package resolution,
CommonJS execution, networking API, permission system, or new standard JavaScript API.

See [extension benchmarks](extension-benchmarks.md) for measurements and validation boundaries.

The `url` Cargo feature installs the standalone Web URL extension and Web IDL.
When `node` is also enabled, the standard builder registers `tuki_node::url::init()`
for `node:url`. That descriptor depends on `url` and `node`. The filesystem
extension depends on `node-url` and reuses its file URL conversions. The `node`
extension itself remains independent of Web URLs and registers `node:querystring`.
See [URLs](url.md) for private helpers, lifecycle and backend choices.
