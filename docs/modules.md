# Module loading and TypeScript

Tuki executes native ECMAScript modules. JavaScript and TypeScript entrypoints,
static imports, and dynamic imports use the same loading pipeline. QuickJS still
owns module linking, evaluation, caching, and promise jobs. Tuki's existing custom
event loop drives host operations and top-level await.

## Loading pipeline

The implementation under `crates/tuki-core/src/module_loader` separates these steps:

1. `resolver.rs` resolves specifiers and checks built-in access **before** returning
   a canonical identity. Built-in aliases resolve to the registered namespace name.
   Files resolve to absolute, filesystem-canonical paths, including symlinks.
2. `source.rs` loads UTF-8 source and records its origin (`File`, `Memory`, or
   `Embedded`). `SourceMetadata` carries canonical identity and optional MIME
   Content-Type metadata. There is no remote loader.
3. `analysis.rs` determines `MediaType`, `ModuleFormat`, and `Transformation`.
   A language such as TypeScript is independent of an execution format such as
   ESM or CommonJS. `should_transpile()` is derived from the transformation enum.
4. `source.rs` validates execution support, invokes the optional transpiler when
   required, registers its map, and declares the resulting module with QuickJS.
5. `runtime/tuki.rs` evaluates entrypoints and passes their evaluation promises to
   the existing event loop. Imported modules are declared by `loader.rs` and linked
   and evaluated by QuickJS.

Unsupported binary and data media types are rejected before reading them as UTF-8.
Plain JavaScript goes straight to QuickJS: it is not parsed or transformed by Oxc.

The embedding API's `execute_main(code, Some(path))` uses the same analysis and
transformation pipeline. Existing paths are filesystem-canonicalized. Nonexistent
source paths are absolute and lexically normalized, allowing relative imports
from in-memory source. With no path, source is treated as JavaScript under the
reserved internal entrypoint identity `tuki:main`. Callers cannot supply a trusted
`node:` or `tuki:` entrypoint name.

| Extensions                  | Media type              | Format and support                                                         |
| --------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `.js`, `.mjs`               | JavaScript              | ESM, executable                                                            |
| `.ts`, `.mts`               | TypeScript              | ESM, executable with runtime TypeScript enabled                            |
| `.cjs`                      | JavaScript              | CommonJS, recognized but not executable                                    |
| `.cts`                      | TypeScript              | CommonJS, recognized but not executable                                    |
| `.jsx`, `.tsx`              | JSX, TSX                | Recognized; runtime execution requires a future explicit JSX configuration |
| `.d.ts`, `.d.mts`, `.d.cts` | TypeScript declarations | Never executable                                                           |
| `.json`                     | JSON                    | Recognized but not executable in this phase                                |
| `.yaml`, `.yml`             | YAML                    | Recognized but not executable                                              |
| `.txt`, `.text`             | Text                    | Recognized but not executable                                              |
| `.wasm`                     | WebAssembly             | Recognized but not executable                                              |
| Other extensions            | Unknown                 | Rejected                                                                   |

Extension detection is case-insensitive and checks declaration suffixes first.
The analysis layer can consume known MIME types, including MIME parameters.
Content-Type can select the language without changing an explicit `.cjs`/`.cts`
CommonJS format. Filesystem modules currently have no MIME metadata.

Private modules use the owning extension and explicit grants on direct dependencies.
Core intrinsics are accessible from installed extensions.
Source transformation does not grant trust. Cached modules, dynamic imports,
bare built-in aliases, and filesystem lookalikes retain the same access checks.
Public built-ins remain lazy unless bootstrap requires them.

## Transpilation and build features

`tuki-transpiler` integrates Oxc 0.162's parser, semantic syntax analysis,
TypeScript transformer, JavaScript code generator, and source-map generator.
It returns JavaScript and an owned source map. It does not bundle, resolve
packages, or check TypeScript types. ESM syntax and import extensions are
preserved. Enums, namespaces, parameter properties, type annotations, and type-only
imports are covered by automated tests.

Parser, semantic, and transformation diagnostics include the original identity,
one-based line, and UTF-16 column. ECMAScript line terminators are accounted for.
CommonJS TypeScript constructs (`export =` and value `import = require(...)`)
are rejected before Oxc can lower them to `module.exports` or `require` calls.
Decorators are rejected explicitly because no decorator semantics have been
selected and Oxc's default would preserve syntax QuickJS cannot execute.
Transforms that would inject the unavailable Oxc helper package are also rejected.

The internal transpiler accepts explicit JSX options, including a tested classic
factory other than React. Runtime JSX/TSX execution is deliberately unavailable
until there is an explicit user-facing configuration. There is no implicit JSX
runtime or React dependency.

The Oxc APIs used here accept programmatic options, not a native tsconfig file
reader. Tuki does not discover `tsconfig.json`, resolve `paths` aliases, or introduce
a separate config parser in this phase.

```sh
# Default: runtime TypeScript support enabled.
cargo build -p tuki-cli --release
./target/release/tuki application.ts

# JavaScript-only executable: no Oxc transformer in the target dependency graph.
cargo build -p tuki-cli --release --no-default-features
```

Embedders can use `tuki-core` with `default-features = false` for the same
JavaScript-only runtime. The feature is named `typescript` in both crates.

## TypeScript-authored built-ins

Core intrinsics live under `crates/tuki-core/src/js`. API built-ins live in each
extension's `js` directory. Their build scripts call the shared
`tuki_transpiler::build::compile_directory` helper as a host build dependency. It
recursively discovers `.ts` files and skips declarations. It writes JavaScript and `.js.map` files under
`OUT_DIR/builtins`, retaining the relative directory structure. It watches source
files and directories so additions and removals also trigger a rebuild. Stale outputs are removed before compilation so deleted sources cannot leave
embeddable generated files. Syntax or transformation errors fail the Cargo build.

```rust
builtin_modules! {
    tuki {
        Private "core/ops" => native(CoreOps),
    }

    node {
        "fs" => ts("fs.ts"),
    }
}
```

`ts()` embeds the generated JavaScript and map using `OUT_DIR`. The per-runtime extension registry
owns names, aliases, access policy, and lazy loading. See [extensions](extensions.md)
for the owning descriptors, initialization, and external package examples. `native()` and `js()`
remain supported. Declaration files such as `core/ops.d.ts` describe private
native operations for tooling. No type checker runs during the build.

Built-ins never need runtime transpilation. Disabling the runtime `typescript`
feature removes the Oxc transformer from the executable's normal dependency
graph, while retaining the host compiler for building embedded built-ins. Maps
remain available in either executable. Generated JavaScript and maps stay in
Cargo's target directory and must not be committed.

Building Tuki needs Rust/Cargo and the existing native C build toolchain. It does
not need Node.js, npm, pnpm, or tsc. pnpm/Oxfmt remain development formatting tools.

## Native source mapping

QuickJS exposes structured CallSite objects through its existing
`Error.prepareStackTrace` hook. Tuki installs a Rust formatter before user code
and captures the original CallSite methods. It does not parse formatted stack
strings, patch the engine, or add execution-instruction hooks.

Each runtime owns its map registry, keyed by canonical module identity. User maps
are prepared after transpilation. Embedded maps are registered with lazily loaded
built-ins and decoded only when a stack visits them. Cached token ranges and
binary searches avoid decoding mappings on every stack. The registry does not
retain copies of source text or generated user JavaScript.

QuickJS reports one-based UTF-8 byte columns. Source maps use zero-based UTF-16
columns. Prepared conversion tables for non-ASCII generated lines bridge these
representations before lookup. Original positions are rendered with one-based
UTF-16 columns. Unmapped frames keep their engine locations, and native frames,
function names, and error messages retain their existing behavior.

This covers `Error.stack`, uncaught exceptions, unhandled promise rejections, and
`console.trace()` for both user TypeScript and internal built-ins. The formatter
makes no JavaScript calls while holding a map/state borrow. Its persistent
intrinsic handles are released before destroying the owning QuickJS runtime.

Limitations:

- Overriding `Error.prepareStackTrace` replaces Tuki's automatic formatter.
- QuickJS currently supplies at most 64 structured frames to this hook. Tuki
  cannot recover omitted frames or asynchronous ancestry absent from the engine.
- Source locations retain QuickJS's instruction-level precision and Oxc's mapping
  precision. A call may point at an argument rather than the start of an expression.
- There is no external/inline source-map discovery or chained-map composition yet.
  The registry and prepared-map layer can accommodate these later.
- There is no TypeScript type checking, persistent transpilation cache, JSX runtime
  configuration, package resolution, CommonJS execution, `require()`, HTTP loading,
  or JSON/YAML/WebAssembly execution in this milestone.

## Validation

```sh
pnpm format:check
cargo check --workspace
cargo test --workspace
cargo test --workspace --no-default-features
cargo test --workspace --release
cargo test --workspace --release --no-default-features
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --workspace --no-default-features --all-targets -- -D warnings
cargo test -p tuki-cli --test cli -- --ignored
cargo test -p tuki-cli --release --test cli -- --ignored
```

The core `builtin_build` integration test exercises compilation, maps, declaration-file
exclusion, diagnostics, and removal of stale generated files using the build script
itself. Runtime tests cover media analysis, mixed graphs and canonical identity, top-level await,
source-located diagnostics, mapped stacks and console traces, isolated runtime
maps, compiled built-ins, cached private access, and disabled runtime TypeScript.
The optional Node comparisons exercise the existing runtime and encoding APIs.
See [module benchmarks](module-benchmarks.md) for measured size, startup, memory,
and immediate scheduling results and methodology.
