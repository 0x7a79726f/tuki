# Module system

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
files. Ordinary import paths must not search extensions or directory indexes unless the
runtime opts in to sloppy imports. Keep sloppy probing in `resolver.rs`, limit it to path
and `file:` requests outside `node_modules`, and leave package resolution unchanged.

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
implicitly. JSX options come from a runtime pragma in the file or from the JSX compiler
options of one project file per runtime, loaded through `oxc_resolver` on first use. Read no
other compiler options and do not add a separate configuration system without a concrete
request.

## Embedded filesystem and `tuki compile`

`tuki_core::vfs::Vfs` is the read-only filesystem of an executable built by `tuki compile`.
It is passed to `RuntimeBuilder::vfs` and owned by that runtime and its workers
(`WorkerContext::vfs`). Do not store it in process-wide state. Code with a `Ctx` gets it from
`tuki_core::vfs::current`.

Paths below `vfs::root()` (`/$tuki`, or `B:\$tuki` on Windows) never fall back to the host.
Module resolution and loading read files through `ModuleFiles`, the `oxc_resolver::FileSystem`
that overlays the VFS on the host. Do not call `std::fs` directly in the module loader. Use
`resolution.files()`, or `vfs::read`/`vfs::real_path` with the runtime's VFS. Extensions that
accept paths must check `vfs.contains(path)` before touching the host, and return `EROFS` for
operations that would change an embedded path.

`Tuki::collect_module_graph` walks the literal dependencies that `syntax::dependencies` finds
and resolves them with the runtime's own resolver, so compilation and execution agree on every
resolved file. A `FileAccessLog` passed to `RuntimeBuilder::file_access_log` records the
package.json files and symbolic links that resolution reads, so that the executable can
resolve the same way. `Tuki::compile_module_ahead` compiles TypeScript and JSX into the
embedded module table. `source::javascript` prefers that code and its source map, and keeps
the original path as the module identity.

The payload format is documented in `crates/tuki-core/src/vfs.rs`. Parse it with bounds checks
and never trust offsets, names or counts from it.
