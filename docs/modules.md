# Module loading and TypeScript

Tuki executes ECMAScript modules and CommonJS modules. JavaScript and TypeScript
entrypoints, static imports, dynamic imports, and `require()` use the same loading
pipeline. LibJS owns ESM linking, evaluation, evaluation status, and promise jobs. Tuki
keeps one module record per canonical identity and its custom event loop drives host
operations and top-level await.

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
   ESM or CommonJS. Package metadata or syntax detection determines `.js` and `.ts`
   formats. `should_transpile()` is derived from the transformation enum.
4. `source.rs` validates execution support, invokes the optional transpiler when
   required, registers its map, and parses the resulting module with LibJS.
   CommonJS sources are declared as synthetic ES modules whose evaluation runs the
   CommonJS loader. `syntax.rs` holds the Oxc parser analysis, `commonjs.rs` the
   CommonJS integration, and `evaluation.rs` the synchronous evaluation guard.
5. `loader.rs` implements LibJS's module loading host hook. Static imports, dynamic
   imports, entrypoints, and synchronous loads all go through it, so every request is
   resolved with access control and returns the same record for the same identity.
   `runtime/tuki.rs` evaluates entrypoints, and the evaluation promises run through the
   existing event loop. LibJS links and evaluates the graph.

Unsupported binary and non-JSON data media types are rejected before reading them as UTF-8.
Plain JavaScript is never transformed by Oxc. The Oxc parser reads some JavaScript for
analysis only: untyped `.js` files that contain a CommonJS hint, CommonJS modules imported
from ESM, and ES modules loaded by `require()`. LibJS compiles the original text.

The embedding API's `execute_main(code, Some(path))` uses the same analysis and
transformation pipeline. Existing paths are filesystem-canonicalized and converted to file URLs. Nonexistent
source paths are absolute and lexically normalized, allowing relative and package imports
from in-memory source. With no path, source is treated as JavaScript under the
reserved internal entrypoint identity `tuki:main`. Callers cannot supply a trusted
`node:` or `tuki:` entrypoint name.

| Extensions                  | Media type              | Format and support                                                         |
| --------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `.js`                       | JavaScript              | Package type, or syntax detection without one                              |
| `.mjs`                      | JavaScript              | ESM                                                                        |
| `.ts`                       | TypeScript              | Package type, or syntax detection; requires runtime TypeScript             |
| `.mts`                      | TypeScript              | ESM with runtime TypeScript enabled                                        |
| `.cjs`                      | JavaScript              | CommonJS                                                                   |
| `.cts`                      | TypeScript              | CommonJS with runtime TypeScript enabled                                   |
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

`ResolveMode::Import` is used by ESM imports and `import.meta.resolve`. `ResolveMode::Require`
is used by `require()`, `require.resolve()`, and `createRequire()`. Both are available through
the Rust `Tuki::resolve_module(referrer, specifier, mode)` method. The referrer is a canonical
module identity. Resolution does not load or evaluate the target.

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
entrypoint does not make it executable.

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

Without a package type, Tuki parses the source with Oxc to choose a format:

1. TypeScript `export =` or `import x = require()` selects CommonJS.
2. Static imports or exports, `import.meta`, top-level await, or a top-level lexical
   declaration of a wrapper name (`require`, `module`, `exports`, `__filename`,
   `__dirname`) selects ESM.
3. Otherwise, files under `node_modules` are CommonJS, as in Node.
4. Otherwise, local files that reference a wrapper name are CommonJS.
5. Everything else is ESM.

Rule 5 differs from Node, which treats such local files as CommonJS. It keeps existing
standalone Tuki scripts running as ES modules. Local files without any wrapper name in
their text skip the parse. Source the parser rejects is left to LibJS, which reports
the syntax error.

## Identity and module metadata

Equivalent relative paths, absolute paths, package requests, aliases, symlinks, and file
URLs share the same canonical file URL, which maps to one module record. Queries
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

File modules also get `import.meta.filename` and `import.meta.dirname`, the canonical path
and its directory, as in Node. Other modules do not define them.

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

JSON imports require `type: 'json'`. Other types and a JSON attribute on JavaScript are
rejected with typed errors and Node-style codes. Validation runs in the loading hook
before the module record lookup, so cached modules cannot bypass it. Empty attribute
objects retain ordinary ESM cache identity.

Attribute names other than `type` never reach Tuki. LibJS rejects them before calling the
host, as the ECMAScript specification requires: a static import fails with a `SyntaxError`
and `import()` rejects with a `TypeError`. Neither carries Node's
`ERR_IMPORT_ATTRIBUTE_UNSUPPORTED` code, because the host hook that lists supported
attributes cannot see the requested names.

A native module parses the JSON as data through LibJS's JSON parser and exposes only
`default`. It does not generate JavaScript from JSON text or depend on mutable `JSON.parse`.
UTF-8 BOMs are accepted. Malformed JSON reports a `SyntaxError` with the source identity
and parser locations. Native module exports hold the parsed value. `require()` of the same
file returns the same object, whichever loader parses it first. JSON package subpath exports
use the same loader and attribute validation.

## CommonJS and interoperability

CommonJS modules run inside the usual function wrapper with `exports`, `require`,
`module`, `__filename`, and `__dirname`. `this` is `module.exports`. The wrapper is sloppy
mode unless the source has a `"use strict"` directive. `__filename` is a filesystem path,
while stacks and `import.meta.url` use the file URL identity. A leading `#!` line is
ignored.

Each runtime owns its CommonJS state. `require.cache` maps filenames to `Module` objects.
A module enters the cache before it runs, so cycles see partial exports. A module that
throws is removed from the cache and runs again on the next `require()`. `Module` objects
expose `id`, `path`, `exports`, `filename`, `loaded`, `children`, `paths`, and `parent` in
Node's key order. `require.main` is the CommonJS entrypoint module, or `undefined` when the
entrypoint is ESM.

`require()` uses require-mode resolution: `require` conditions, `.js`, `.json`, and `.node`
extension search, directory indexes, and `NODE_PATH`. Built-ins resolve before packages and
keep their access checks. Private extension modules are not reachable from user code. A
built-in with a default export returns that value. Others return their namespace.

### Importing CommonJS from ESM

```js
// counter.cjs
exports.count = 1;

// main.mjs
import counter, { count } from './counter.cjs';
import * as namespace from './counter.cjs';

console.log(counter === namespace.default, count, namespace['module.exports'] === counter);
```

`default` and `module.exports` are the value of `module.exports`. Named exports are found
statically, without running the module, using the rules of Node's `cjs-module-lexer`:

- `exports.name =`, `exports['name'] =`, and the same through `module.exports`.
- `Object.defineProperty(exports, 'name', ...)` with a `value` or a getter that returns an
  identifier or member expression. Any other getter removes a name defined this way.
- `module.exports = { a, b: c, 'd': e, ...require('x') }`, stopping at the first property
  the lexer cannot read.
- Re-exports from `module.exports = require('x')`, top-level TypeScript `__exportStar` and
  `__export` calls, and Babel's filtered `Object.keys(x).forEach` loop.

Tuki walks an AST instead of a token stream. The Node differential fixture covers the
lexer's documented cases, including its quirks. For example, an `async` method in an
exported object literal exports the name `async`. Named exports are snapshots taken when
the CommonJS module finishes running. Later assignments update `module.exports` but not
the bindings.

### Requiring ESM

```js
const namespace = require('./values.mjs');
```

`require()` of an ES module returns its module namespace object, the same object `import()`
returns. When the module has a default export and no `__esModule` export, Tuki returns a
namespace that also has `__esModule: true`, as Node does.

The module graph must finish synchronously. Before linking, Tuki walks the loaded graph
and reads each module's LibJS evaluation status. Evaluated modules and their dependencies
are skipped. If an unevaluated module uses top-level await, `require()` throws
`ERR_REQUIRE_ASYNC_MODULE` and no module in the graph has run. If a module is still linking
or evaluating, `require()` throws `ERR_REQUIRE_CYCLE_MODULE`. These checks must happen first
because LibJS fails an internal assertion and aborts the process when asked to link a module
that is evaluating.

A unit test in `module_loader/evaluation.rs` reproduces that abort in a child process, so
the engine behavior stays documented without taking down the test runner. The CLI tests run
cycles through evaluating entrypoints, CommonJS requiring an evaluating ES module, mixed
cycles, re-entrant `require()`, top-level await, failed evaluation, concurrent dynamic
imports, and repeated loads, each in its own process. These must end with JavaScript errors
or results, never a signal.

LibJS keeps the result of every evaluated module: its namespace, or the original
evaluation error. Later loads of the same identity, including after
`delete require.cache[filename]`, reuse that record, and a failed evaluation rethrows the
same error object, as in Node. Cycle errors are not kept, because the graph may finish
evaluating later. When Tuki adds `__esModule` to a namespace, it creates one small facade
module per identity, which stays until the runtime is dropped.

Trusted built-ins use the same mechanism to load other built-ins on first use. Those loads
also check built-in graphs and report `ERR_LAZY_MODULE_ASYNC` and `ERR_LAZY_MODULE_CYCLE`.
See [lazy built-in modules](extensions.md#lazy-built-in-modules).

### `require` inside ES modules

An ES module that uses `require` without declaring or importing it gets a module-local
`require`, as in Bun. Tuki appends a hidden import of `tuki:core/require` after the module
source, so source positions do not move. The specifier only resolves for modules that
received the injection. `require` is never a global.

```js
import { readFileSync } from 'node:fs';

const config = require('./config.json');
```

### `node:module`

`node:module` provides `createRequire`, `builtinModules`, `isBuiltin`, and `Module`.
`createRequire` accepts an absolute path, a file URL string, or a URL object. Its `require`
has `resolve`, `resolve.paths`, `cache`, and `main`.

Errors carry Node's codes: `MODULE_NOT_FOUND` with a require stack, `ERR_INVALID_ARG_TYPE`,
`ERR_INVALID_ARG_VALUE`, `ERR_REQUIRE_ASYNC_MODULE`, `ERR_REQUIRE_CYCLE_MODULE`,
`ERR_UNKNOWN_FILE_EXTENSION` for JSX, TSX, and declaration files, and `ERR_DLOPEN_DISABLED`
for `.node` addons.

### TypeScript CommonJS

`.cts` files, and `.ts` files in CommonJS scope, support `export =` and
`import x = require()`. Oxc lowers them to `module.exports` and `require()` before the
CommonJS wrapper runs. ESM TypeScript still rejects both forms. TypeScript CommonJS needs
the `typescript` feature like other TypeScript.

### Interop limitations

- LibJS's module status type is not part of its embedding API. Tuki reads the status
  through its `Debug` name, so a renamed variant upstream needs a matching change here.
- Node throws `ERR_REQUIRE_ESM_RACE_CONDITION` when `require()` meets a module that a
  concurrent `import()` is still loading. Tuki loads synchronously, so that `require()`
  succeeds and both calls share one evaluation.
- The CommonJS wrapper header shares the first source line. Stack traces correct the
  column, but a custom `Error.prepareStackTrace` receives the unadjusted column for
  first-line frames.
- A custom `Error.prepareStackTrace` receives the CommonJS loader frames that the default
  formatter hides.
- `module.register`, loader hooks, `require.extensions`, `Module._load`, and other private
  Node internals are not implemented.
- Native addons, Node-API, and remote imports are not supported.

## Compatibility boundaries

Resolution success does not guarantee a package can execute. Native addons and runtime
APIs beyond the installed extensions remain unsupported. There is no package manager or
automatic installation. Package tests create local fixtures and do not contact a package
registry. The opt-in npm smoke suite is the exception.

Local untyped files without wrapper references default to ESM for compatibility with
existing Tuki applications. Node treats them as CommonJS. Format detection uses Oxc's
grammar, so it can accept syntax LibJS later rejects. TypeScript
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
In ES modules, CommonJS TypeScript constructs (`export =` and value
`import = require(...)`) are rejected before Oxc can lower them. The transpiler's
`commonjs` option enables them for CommonJS sources. It does not convert import or
export declarations to CommonJS, and it drops the `"use strict"` directive Oxc would
add unless the source contains one.
Decorators are rejected explicitly because no decorator semantics have been
selected and Oxc's default would preserve syntax LibJS cannot execute.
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
owns names, aliases, access policy, and lazy loading. Private built-ins can defer other
built-ins with `tuki:core/lazy`, which works the same in JavaScript-only executables because
built-ins are compiled at build time. See [extensions](extensions.md)
for the owning descriptors, initialization, and external package examples. `native()` and `js()`
remain supported. Declaration files such as `core/ops.d.ts` describe private
native operations for tooling. No type checker runs during the build.

Built-ins never need runtime transpilation. Disabling the runtime `typescript`
feature removes the Oxc transformer from the executable's normal dependency
graph, while retaining the host compiler for building embedded built-ins. Maps
remain available in either executable. Generated JavaScript and maps stay in
Cargo's target directory and must not be committed.

Building Tuki needs Rust/Cargo and the LibJS native dependencies described in
[the JavaScript engine](libjs.md). It does not need Node.js, npm, pnpm, or tsc. pnpm/Oxfmt remain development formatting tools.

## Native source mapping

LibJS saves structured frames when an error is created: a function name, a file, and a
line and column for each frame. Tuki reads them through the embedding API and builds
`Error.prototype.stack`, `Error.captureStackTrace`, and the CallSite objects passed to
`Error.prepareStackTrace` in `tuki:core/stack`, which runs before user code. It does not
parse formatted stack strings, patch the engine, or add execution-instruction hooks.

Each runtime owns its map registry, keyed by canonical module identity. User maps
are prepared after transpilation. Embedded maps are registered with lazily loaded
built-ins and decoded only when a stack visits them. Cached token ranges and
binary searches avoid decoding mappings on every stack. The registry does not
retain copies of source text or generated user JavaScript.

LibJS reports one-based lines and one-based columns counted in code points. Source maps
use zero-based UTF-16 columns. For generated lines that contain characters outside the
Basic Multilingual Plane, Tuki records where they are and converts columns before lookup.
Original positions are rendered with one-based UTF-16 columns. Unmapped frames keep
their engine locations. A stack is formatted once, on first read, and cached.

For `throw new Error()`, LibJS reports the column of `new`, as V8 does. QuickJS reported
the column of `Error`, so some expectations moved during the engine migration.

This covers `Error.stack`, uncaught exceptions, unhandled promise rejections, and
`console.trace()` for both user TypeScript and internal built-ins. The formatter
makes no JavaScript calls while holding a map/state borrow.

Limitations:

- `error.stack` contains only the frames, without V8's leading `Error: message` line.
  This matches Tuki's earlier behavior. Uncaught errors are printed with the heading.
- Overriding `Error.prepareStackTrace` replaces Tuki's automatic formatter. CallSites
  provide `getFileName`, `getFunctionName`, `getLineNumber`, `getColumnNumber`, `isNative`,
  and `toString`. There is no `getFunction` or `getThis`, because LibJS does not save them.
- Some simple built-ins, such as `JSON.parse`, run without their own execution context
  in LibJS, so errors they throw have no native frame for them.
- After an `await` resumes, LibJS can report the async function twice instead of V8's
  `at async caller` frame. Tuki cannot tell the duplicate apart through the API.
- Source locations retain LibJS's precision and Oxc's mapping precision. A call may point
  at an argument rather than the start of an expression.
- There is no external/inline source-map discovery or chained-map composition yet.
  The registry and prepared-map layer can accommodate these later.
- There is no TypeScript type checking, persistent transpilation cache, JSX runtime
  configuration, HTTP loading, or YAML/WebAssembly execution.
- CommonJS wrappers share their first line with the wrapper header. The built-in
  formatter subtracts the header width from first-line columns.

The default formatter omits frames whose file is the `tuki:core/commonjs` loader. It also
omits a native frame whose caller is a loader frame, which is the `apply` that invokes each
wrapper. The check uses the CallSite file name before source mapping. Only registered
built-ins have `tuki:` identities, so user code cannot hide its own frames. Custom
`Error.prepareStackTrace` hooks still receive every frame. When `Error.stackTraceLimit` cuts
the stack inside the loader, a native frame whose caller is missing stays visible.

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
pnpm test:differential
pnpm test:differential --release
pnpm test:npm:install
pnpm test:npm
```

`pnpm test:npm:install` installs the pinned packages from the smoke lockfile.
`pnpm test:npm`
compares Tuki's output with Node's for lodash, lodash-es, zod, nanoid, hono, and semver.
The suite also compares uuid, crypto-js, and jose. Its single known difference is
jose JWT claims requiring `structuredClone()`. A changed expectation fails the suite.

The core `builtin_build` integration test exercises compilation, maps, declaration-file
exclusion, diagnostics, and removal of stale generated files using the build script
itself. Runtime tests cover media analysis, mixed graphs and canonical identity, top-level await,
source-located diagnostics, mapped stacks and console traces, isolated runtime
maps, compiled built-ins, cached private access, and disabled runtime TypeScript.
`tests/modules/commonjs` covers public CommonJS execution and interop. Rust tests
retain independent caches and native memory-retention checks, and
`crates/tuki-core/tests/module_syntax.rs` covers format detection and export analysis.
The optional Node comparisons exercise runtime, encoding, package resolution, JSON, and
CommonJS interop through `tests/differential/fixtures/commonjs-differential`.
See [package benchmarks](package-benchmarks.md) and [CommonJS benchmarks](commonjs-benchmarks.md).
See [module benchmarks](module-benchmarks.md) for measured size, startup, memory,
and immediate scheduling results and methodology.
