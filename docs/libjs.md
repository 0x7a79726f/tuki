# The JavaScript engine

Tuki uses Ladybird's LibJS through its Rust embedding API at revision
`6a723286c2e4fe07ae6b2029812530e47e8799e7`. Cargo resolves the upstream Rust crates from Git and
[libjs-sys](https://github.com/tukijs/libjs-sys) downloads the exact immutable native
archives matching that revision. Tuki does not fork or patch Ladybird.

## Default build

Install Rust 1.98.0, Clang, and the platform linker and SDK. Linux uses Clang 22 and
LLD in Tuki CI; macOS uses the Xcode command line tools. Windows requires clang-cl
and the MSVC toolchain. Then run:

```sh
cargo build --release -p tuki-cli
```

Cargo builds LibJS's Rust crates and the small LibCore/Tokio bridge locally. It does
not compile ICU or upstream C++ dependencies on the default path. The downloaded
archives are SHA-256 verified and cached under `$CARGO_HOME/libjs-cache` (or
`~/.cargo/libjs-cache`); `LIBJS_CACHE_DIR` overrides that location.
`LIBJS_OFFLINE=1` prevents archive downloads, provided the cache is populated.
Cargo's own offline mode also requires its Rust dependencies to be cached.

## Building native dependencies from source

```sh
LIBJS_FROM_SOURCE=1 cargo build --release -p tuki-cli
# Or use the Cargo feature:
cargo build --release -p tuki-cli --features libjs-from-source
```

Source builds use libjs-sys's build recipe and require Python 3.12+, CMake 3.30+,
Ninja, Git, Clang 22 (Xcode 26 SDK on macOS), and make on Unix.
Source builds are host-native only. See the [libjs-sys README](https://github.com/tukijs/libjs-sys)
for archive overrides, mirrors and offline options.

## Platforms

The pinned release passed its native build and smoke-test matrix for macOS ARM64
and x86-64, Linux GNU ARM64 and x86-64, and Windows MSVC x86-64. Tuki's integration
CI independently tests the runtime. Native archives use macOS 14.4+ and CPU
baselines Apple M1, x86-64-v2, or Armv8.2-A on Linux ARM64. Linux's minimum glibc
version is not independently established. Musl and Windows ARM64 are not supported.

## Native Windows setup

Use an x64 Visual Studio Developer PowerShell or Native Tools command prompt with
the C++ workload, Windows SDK, LLVM 22 (clang-cl and lld-link) and Rust installed.
Ladybird's Git tree includes long test fixture paths. On Windows, use a short Cargo
home (especially on fresh checkouts) and enable Git long paths before the first build:

```powershell
$env:CARGO_HOME = "C:\c"
$env:CARGO_NET_GIT_FETCH_WITH_CLI = "true"
git config --global core.longpaths true
```

The archives use the dynamic MSVC release CRT in both debug and release builds.

```powershell
cargo build -p tuki-cli --release
# Optional supervised build on low-memory machines:
python tools/libjs/run_build.py cargo build -p tuki-cli --release
```

For source builds, additionally install CMake, Ninja, Python and Git, and set
`$env:LIBJS_FROM_SOURCE = "1"`. The resulting executable needs the Visual C++
runtime but no Ladybird or ICU DLLs.

## Embedding

Cargo resolves the same pinned dependencies for external Rust projects. Their root
workspace must supply a suitable compiler/linker and Rust toolchain. On Windows,
the executable should reserve an 8 MiB stack (e.g. `-C link-arg=/STACK:8388608`);
Tuki's own root Cargo configuration is not inherited by dependents. For faster
interpreter generation, embedders can set `[profile.dev.package.flapc]` and
`[profile.release.package.flapc]` to `opt-level = 3`. If building with a local
Ladybird/vcpkg tree, use `LADYBIRD_LINKS_AK=1` to avoid compiling a duplicate AK
math implementation. Tuki's independent-workspace CI exercises this path.

## Version reporting

`tuki_core::engine::version()` returns the pinned Ladybird commit, and `ENGINE_NAME` is
`LibJS`. With the `node` extension, `process.versions.libjs` reports the same commit. Tuki
does not report Node or V8 versions.

## Threads and garbage collection

Each runtime owns one LibJS VM and one realm, on the thread that created it. `Tuki` is
neither `Send` nor `Sync`. Several runtimes can share a thread, and runtimes on different
threads are independent.

LibJS uses threads of its own, for parallel garbage collection marking and for compiling
JIT code in the background. Tuki leaves both enabled. JavaScript execution, native
operations, and extension state stay on the runtime's thread. Asynchronous native
operations run as `Send` Rust futures on Tokio, carry only owned Rust data, and settle
their promises back on the runtime's thread. The host state that Tuki stores in the VM,
which holds module records and retained callbacks, is traced only on the owning thread.
Native objects created by extensions hold Rust data and no references to JavaScript
values, so collector threads never touch them.

Every public value handle roots its cell, including when the handle is stored in a Rust
`Vec` or `Box`. Handles implement `Clone`, not `Copy`. Their context lifetime prevents
access after the VM is dropped, and conversions and calls reject values from another VM.
Module factories return opaque, rooted `ModuleRecord` handles with the same context
lifetime and ownership checks, rather than exposing engine pointers.

Use `Persistent::save(value)` to retain a value across context calls.
`persistent.restore::<Object>(ctx)` returns an error if the original runtime was dropped
or `ctx` belongs to another runtime. Runtime shutdown revokes every registered root,
including externally retained exceptions and deliberately forgotten handles. Cloning or
dropping a persistent handle after shutdown is safe.

Native state borrow conflicts return errors. A native object remains rooted while a
borrow guard exists, including during callback re-entry. Callback arguments are copied
out of collector-visible lists before JavaScript runs, so no list borrow spans a call.

LibJS has no public API for heap statistics, so `process.memoryUsage()` reports 0 for its
heap fields. `Tuki::run_gc()` runs a full collection.

## LibCore event loop adapter

LibGC schedules collector maintenance, such as sweeping idle heap blocks, through LibCore
timers and deferred calls. `crates/tuki-core/native/core_tokio.cpp` installs a LibCore
event loop implementation that forwards those timers to Tuki's Tokio event loop, which
runs them between host tasks and while it waits. Tokio stays the only scheduler, and there
is no second event loop or polling thread.

LibCore keeps one event queue per thread, so all runtimes on a thread share one adapter.
The first runtime attaches it and it is detached after the last runtime on the thread is
dropped. LibCore work never keeps a runtime alive: a program whose own work is finished
exits even if the collector has maintenance scheduled.

## Shutdown

Dropping a runtime releases its resources in this order:

1. Pending native operations, timers, and ticks are cancelled. Completions that arrive
   later are ignored.
2. Module resolution state, including prepared CommonJS sources, is released.
3. Extension state is cleared, which drops `Persistent` values it holds.
4. Host state kept by the VM, such as module records and retained callbacks, is released.
5. Remaining roots are revoked while the heap still exists, including handles retained
   outside runtime state. The realm's execution context is removed and the VM is destroyed.
6. If no other runtime on the thread remains, the LibCore adapter is detached.

## Differences from the QuickJS engine

Tuki used QuickJS before LibJS. Applications may notice these differences:

- `Intl` and `Temporal` are available. `DOMException` is implemented by Tuki, and the
  `console` global that LibJS installs is removed unless the console extension is
  installed.
- For `throw new Error()`, stack columns point at `new`, as in V8, instead of at `Error`.
- `process.exit()` interrupts the VM permanently. Later executions on the same runtime
  return `TukiError::Terminated`. Build a new runtime instead.
- A `Uint8Array` returned by a native operation is a copy of the Rust bytes. LibJS keeps
  ArrayBuffer contents in its own isolated storage region and cannot adopt Rust memory.
- The release CLI on macOS is about 60 MB, compared with about 9.7 MB with QuickJS. About
  35 MB of it is read-only data, mostly ICU's Unicode and locale tables, which LibJS needs
  for `Intl` and Unicode support.

## Known LibJS limitations

These come from the pinned LibJS revision. The assertions remain unchanged. The runner
matches their complete failure output against `tests/libjs-expectations.json`, after
normalizing temporary and repository paths. Changed failures and unexpected passes fail
validation. The Rust crypto test likewise requires its exact pinned-engine exception.
See [runtime testing](runtime-testing.md).

- A module with top-level await settles its evaluation by resolving a promise with
  another promise, which calls `Promise.prototype.then`. Code that replaces that method
  before a top-level `await` sees the call. Affected tests:
  `runtime/filesystem-callbacks-use-captured-promise-methods` and the Rust test
  `lazily_loaded_web_crypto_ignores_intrinsics_mutated_before_first_use`.
- Import attribute names other than `type` are rejected by LibJS before Tuki sees them,
  so the error has no `ERR_IMPORT_ATTRIBUTE_UNSUPPORTED` code. Affected tests:
  `modules/json/attributes-are-checked-before-cached-modules-and-on-static-imports` and
  the differential test `node-package-resolution-and-json-behavior-matches`.
- Simple built-ins such as `JSON.parse` run without an execution context, so a stack has
  no native frame for them. Affected test:
  `modules/esm/mapped-error-stacks-preserve-names-native-frames-and-original-lines`.
- There are no heap statistics. Affected test:
  `process heap statistics are available` in
  `tests/node/process/process-timing-and-memory-values-are-well-formed.test.mjs`.
- After an `await` resumes, a stack can list the async function twice instead of V8's
  `at async caller` frame.
- Linking a module that is still evaluating fails a LibJS assertion and aborts the process.
  Tuki checks module status before every synchronous load, so JavaScript cannot trigger
  this. See [module loading](modules.md).
- The engine's module status type is not part of the embedding API. Tuki reads it through
  its `Debug` name. Only the seven known names are accepted. Unknown names reject a
  synchronous graph before linking, just like a graph that may still be evaluating.
- LibRegex expands some nested quantified groups rapidly during compilation. For example,
  construct a source with `'(?:x|'.repeat(depth) + 'a' + ')+b'.repeat(depth)` and compile it
  with `new RegExp('^' + source + '$', 'i')`. On the audited macOS release build,
  depths 10, 14 and 18 took about 0.15 ms, 2.0 ms and 33 ms respectively, before matching.
  Deeper inputs can exhaust the engine's allocation zone. Native glob segment regexes
  use this compiler too; minimatch's flattening does not fix the general engine limitation.
