# Module loading and TypeScript

Tuki executes native ECMAScript modules. JavaScript and TypeScript entrypoints,
static imports, and dynamic imports use the same loading pipeline. QuickJS still
owns module linking, evaluation, caching, and promise jobs. Tuki's existing custom
event loop drives host operations and top-level await.

## Loading pipeline

The implementation under `crates/tuki-core/src/module_loader` separates these steps:

1. `resolver.rs` resolves specifiers and checks built-in access **before** returning
   a canonical identity. Built-in aliases resolve to the registered namespace name.
   `oxc_resolver` handles packages. Files resolve to canonical file URLs, including
   symlinks. URL query strings and fragments remain part of module identity.
2. `source.rs` loads UTF-8 source and records its origin (`File`, `Memory`, or
   `Embedded`). `SourceMetadata` carries canonical identity and optional MIME
   Content-Type metadata. There is no remote loader.
3. `analysis.rs` determines `MediaType`, `ModuleFormat`, and `Transformation`.
   A language such as TypeScript is independent of an execution format such as
   ESM or CommonJS. Package metadata determines ambiguous `.js` and `.ts` formats.
   `should_transpile()` is derived from the transformation enum.
4. `source.rs` validates execution support, invokes the optional transpiler when
   required, registers its map, and declares the resulting module with QuickJS.
5. `runtime/tuki.rs` submits filesystem entrypoints through QuickJS's module loader
   and evaluation cache. Embedded source is declared directly. Evaluation promises
   run through the existing event loop. QuickJS links and evaluates imported modules.

Unsupported binary and non-JSON data media types are rejected before reading them as UTF-8.
Plain JavaScript goes straight to QuickJS: it is not parsed or transformed by Oxc.

The embedding API's `execute_main(code, Some(path))` uses the same analysis and
transformation pipeline. Existing paths are filesystem-canonicalized and converted to file URLs. Nonexistent
source paths are absolute and lexically normalized, allowing relative and package imports
from in-memory source. With no path, source is treated as JavaScript under the
reserved internal entrypoint identity `tuki:main`. Callers cannot supply a trusted
`node:` or `tuki:` entrypoint name.

| Extensions                  | Media type              | Format and support                                                         |
| --------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `.js`                       | JavaScript              | Package dependent; local files without a package type retain ESM           |
| `.mjs`                      | JavaScript              | ESM                                                                        |
| `.ts`                       | TypeScript              | Package dependent; ESM requires runtime TypeScript                         |
| `.mts`                      | TypeScript              | ESM with runtime TypeScript enabled                                        |
| `.cjs`                      | JavaScript              | CommonJS, recognized but not executable                                    |
| `.cts`                      | TypeScript              | CommonJS, recognized but not executable                                    |
| `.jsx`, `.tsx`              | JSX, TSX                | Recognized; runtime execution requires a future explicit JSX configuration |
| `.d.ts`, `.d.mts`, `.d.cts` | TypeScript declarations | Never executable                                                           |
| `.json`                     | JSON                    | Default export with `type: 'json'` import attribute                        |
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

## Package resolution

The standard runtime enables package resolution by default. A minimal engine enables it
with `Tuki::builder().package_resolution(true)`. Disabling it still permits relative,
absolute, and file URL imports. It does not restrict general filesystem access or provide
a security sandbox.

`ResolveMode::Import` is used by QuickJS and `import.meta.resolve`. `ResolveMode::Require`
is available through the Rust `Tuki::resolve_module(referrer, specifier, mode)` method for
future CommonJS integration. The referrer is a canonical module identity. Resolution does
not load or evaluate the target. There is no JavaScript `require` API yet.

Oxc configurations are initialized on the first package request and reused. Import and
require resolution share their filesystem and package metadata cache. Exact-target variants
prevent Oxc's legacy root entrypoint fallback from adding extensions to package map targets.
Format analysis keeps a separate, per-runtime cache of nearest package scopes, including
absent scopes and invalid configurations. No cache contains context-bound JavaScript values.
Package metadata changes require a new runtime. There is no hot reload or cache invalidation API.

Supported requests include scoped and unscoped packages, subpaths, ancestor `node_modules`
traversal, self-references, `exports`, `imports`, conditions, patterns, legacy `main` entries,
and symlinked npm/pnpm layouts. Import conditions are `node`, `import`, `module-sync`, and
`node-addons`. Require conditions replace `import` with `require`. Package key order determines
which matching condition wins. Tuki does not add its own condition. Selecting a native addon
or CommonJS entrypoint does not make that format executable.

Registered built-ins and aliases take precedence. Unknown `node:` and `tuki:` specifiers
are rejected. Package import redirects to Node built-ins return through the registry's
ownership and visibility checks. A denied private import never falls through to a package.
Filesystem identities cannot impersonate extension identities.

ESM relative imports and package subpaths require exact files. They do not try `.js`,
`.ts`, or directory indexes. Legacy package roots can use Node's `main` and index behavior.
Require mode permits its usual `.js`, `.json`, and `.node` searches for ordinary paths.
Browser fields, `module` fields, TypeScript extension substitution, tsconfig discovery,
and path aliases are disabled. ESM ignores `NODE_PATH`. Require mode recognizes it.

Explicit `.mjs` and `.mts` files are ESM. Explicit `.cjs` and `.cts` files are CommonJS.
For `.js` and `.ts`, the nearest applicable `package.json` supplies `"type": "module"`
or `"type": "commonjs"`. Scope lookup stops at `node_modules` boundaries. A nested
package file overrides its ancestor, including when it omits `type`.

Without a package type, local files retain Tuki's standalone ESM behavior. Untyped files
under `node_modules` use Node-style syntax detection. Tuki compiles a CommonJS function
wrapper without executing it. Static imports, exports, `import.meta`, top-level await,
and lexical wrapper-name declarations make a valid module ESM. A wrapper-compatible
source is CommonJS and reports an unsupported-execution error. TypeScript is transformed
before this probe when needed. Plain JavaScript does not pass through Oxc's compiler.

## Identity and module metadata

Equivalent relative paths, absolute paths, package requests, aliases, symlinks, and file
URLs share the same canonical file URL. QuickJS owns the ESM evaluation cache. Queries
and fragments distinguish module instances. `file:///app/value.mjs?one` and
`file:///app/value.mjs?two` read the same file but evaluate independently.

The `url` crate handles file URL encoding and platform path conversions. Filesystem
access excludes queries and fragments. Encoded separators, malformed percent escapes,
and invalid file URL hosts are rejected. CLI paths are filesystem paths; use a file URL
when specifying a URL query or fragment. In-memory source with a filesystem origin uses
the same URL identity and package lookup rules.

`import.meta.url` is the module's canonical identity. For filesystem modules it is an
encoded file URL. Built-ins retain their canonical namespace name. Anonymous embedded
entrypoints use `tuki:main`. These names do not claim to be filesystem locations.

`import.meta.resolve(specifier)` is synchronous and uses the calling module's captured
identity. It applies the same registry access checks and package configuration without
executing the target. Relative file targets can be nonexistent or directories. Actual
imports still require an existing file. Anonymous entrypoints resolve relative to the
working directory captured when the runtime was constructed. Relative requests from
embedded built-ins without a filesystem origin are rejected. Bare package requests without
a filesystem origin use the captured working directory.

Source maps use canonical URL keys. Transpiled user sources, including TypeScript package
entries and URL query variants, retain automatic structured stack remapping.

## JSON modules

```ts
import config from './config.json' with { type: 'json' };

const module = await import('./config.json', { with: { type: 'json' } });

console.log(config === module.default);
```

JSON imports require `type: 'json'`. Other types, unsupported attribute names, and a JSON
attribute on JavaScript are rejected with typed errors and Node-style codes. Validation
runs during normalization before QuickJS cache lookup and again at loading. Cached
modules cannot bypass it. Empty attribute objects retain ordinary ESM cache identity.

A native module parses the JSON as data through QuickJS's JSON parser and exposes only
`default`. It does not generate JavaScript from JSON text or depend on mutable `JSON.parse`.
UTF-8 BOMs are accepted. Malformed JSON reports a `SyntaxError` with the source identity
and parser locations. Native module exports hold the parsed value. Future CommonJS code
can share that value without introducing another ESM cache. JSON package subpath exports
use the same loader and attribute validation.

## Compatibility boundaries

Resolution success does not guarantee a package can execute. CommonJS execution,
ESM/CommonJS interoperability, native addons, and runtime APIs beyond the installed
extensions remain unsupported. There is no package manager or automatic installation.
All package tests create local fixtures and do not contact a package registry.

Local untyped files default to ESM for compatibility with existing Tuki applications.
Node may instead detect them as CommonJS. Untyped dependency syntax detection uses
QuickJS's grammar and can differ for syntax QuickJS does not implement. TypeScript
under `node_modules` is supported by Tuki when runtime transpilation is enabled; Node's
own TypeScript loader has different restrictions. JSX and decorator configuration remain
outside this milestone.

`import.meta.resolve` currently requires package targets to exist. Node can return a
missing exported target URL. Nonexistent relative targets do match Node's behavior.
Some package-directory failures from Oxc report `ERR_MODULE_NOT_FOUND` rather than
`ERR_UNSUPPORTED_DIR_IMPORT`. Direct directory imports report the latter. Exact package
map checking also limits imports that redirect to external legacy packages with implicit
entrypoints. Use explicit package exports for those dependencies. Query/fragment suffixes
on exact package map keys are rejected instead of using Oxc's bundler-style suffix
stripping. Package map patterns with query/fragment characters and require paths with
literal query/fragment characters are not supported yet. File URL and relative ESM
query/fragment identities are supported.

Node v24.22 can skip unsupported attribute checks on an already cached JSON module.
Tuki validates every request, as required by its loader contract. Platform-specific path
conversion uses the URL and filesystem libraries. The automated symlink fixtures run on
Unix; Windows behavior has not been exercised on this machine.

Filesystem identities and stack filenames now use file URLs in the Rust embedding API.
Missing entrypoints return `TukiError::Resolution` with a code, replacing the former
`TukiError::Io` result. Repeated filesystem entrypoint requests reuse the engine cache.
Explicit `execute_main(code, origin)` calls still evaluate each supplied source. `ModuleFormat::Ambiguous` represents untyped dependency syntax
analysis. These are intentional Rust API changes.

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
  or YAML/WebAssembly execution in this milestone.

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
The optional Node comparisons exercise runtime, encoding, package resolution, JSON, and
require-mode resolution without executing CommonJS.
See [package benchmarks](package-benchmarks.md) for this milestone.
See [module benchmarks](module-benchmarks.md) for measured size, startup, memory,
and immediate scheduling results and methodology.
