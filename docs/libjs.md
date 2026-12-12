# The JavaScript engine

Tuki runs JavaScript with LibJS, the engine of the Ladybird browser. It uses LibJS through
the Rust embedding API in `libjs_rust::api` and builds it from a pinned Ladybird revision,
currently `6a723286c2e4fe07ae6b2029812530e47e8799e7`. Tuki does not patch or fork
Ladybird. The only C++ that Tuki compiles itself is a small LibCore event-loop adapter,
described below.

## Building from source

A Tuki build needs these tools on the build machine:

- Rust 1.98.0. `rust-toolchain.toml` selects it, so rustup installs it on first use.
  Newer releases reject the pinned LibJS revision because of new deprecation warnings.
- Clang and, on Linux, LLD. Ladybird's CI uses Clang 22. On macOS, the Xcode command
  line tools provide Clang.
- CMake 3.30 or newer, Ninja, Python 3.12 or newer, and Git. Unix builds also need make.

Before the first Cargo build, and again whenever the pinned revisions change, run:

```sh
python3 tools/libjs/bootstrap.py
cargo build --release -p tuki-cli
```

The script fetches the parts of the Ladybird checkout that Cargo needs into
`third_party/ladybird`, along with the LLVM libc headers that Ladybird's AK library
includes. It then builds ICU and the C++ libraries that LibJS's Rust crates call (AK,
LibCore, LibThreading, LibGC, LibTextCodec, and LibUnicode) as static archives in
`target/libjs-native/<target>`. Set `TUKI_LIBJS_NATIVE_DIR` to put them elsewhere, for
example in a CI cache. Every download is pinned by revision or checksum. A finished build
records its configuration and is reused while that configuration still matches. Source
validation compares file contents, so a fresh checkout can reuse restored archives even
when its file timestamps are newer. CI keys native caches by the complete configuration,
including the compiler, CMake, Rust toolchain, target, revisions, and source hashes.

Cargo builds LibJS itself and every Rust crate in the normal Cargo graph. The `tuki-core`
build script links the native archives statically and fails with a hint to run the
bootstrap script when they are missing or were built for another configuration.

The resulting executables do not need Ladybird, CMake, LLVM, or ICU at runtime. On macOS
they link only system libraries and frameworks: `libc++`, `libiconv`, `libSystem`,
`libobjc`, CoreFoundation, CoreGraphics, CoreLocation, CoreServices, Foundation, and
IOSurface, which Ladybird's native libraries require.

## Platforms

| Platform               | Status                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| macOS, Apple silicon   | Built and tested. macOS 14.4 or newer.                                                        |
| Linux, aarch64 (glibc) | Native libraries build with Clang 22 on Ubuntu 24.04. Cargo build and tests not yet verified. |
| Linux, x86_64 (glibc)  | Debug build and suites pass under Rosetta emulation. Native CI validation is pending.         |
| macOS, Intel           | Configured. Not verified.                                                                     |
| Windows, x86_64 (MSVC) | Native clang-cl build with JIT enabled. See the setup below.                                  |

Native archives target the same CPU baselines as Ladybird's portable builds: Apple M1 on
Apple silicon, x86-64-v2 on x86_64, and Armv8.2-A on Linux aarch64.

## Native Windows setup

Use an x64 Native Tools command prompt or Developer PowerShell for Visual Studio 2022.
Install the Desktop development with C++ workload, the MSVC x64 libraries, and the Windows
10/11 SDK. Install LLVM 22 (including clang-cl, lld-link and compiler-rt), CMake 3.30 or
newer, Ninja, Git, Python 3.12 or newer, and rustup. Put their executables on PATH before
building. The target is `x86_64-pc-windows-msvc`; MinGW and Windows ARM64 are not supported.

```powershell
python tools/libjs/bootstrap.py
python tools/libjs/run_build.py cargo build -p tuki-cli
python tools/libjs/run_build.py cargo build -p tuki-cli --release
python tools/libjs/run_build.py cargo build -p tuki-cli --no-default-features
pnpm test:runtime --runtime ./target/debug/tuki.exe --javascript-only
```

The bootstrap uses Ladybird's pinned native Windows configuration in
`Meta/CMake/presets/CMakeWindowsPresets.json` and `Meta/CMake/compile_options.cmake`:
clang-cl, Ninja, the x86-64-v2 baseline and the Windows SDK. The LibJS `jit` Cargo feature
remains enabled in every Tuki feature configuration, including JavaScript-only builds.
Native archives use the dynamic release CRT (`/MD`) in both debug and release Cargo
builds. Executables require the Microsoft Visual C++ runtime, but no ICU or Ladybird DLLs.
ICU is compiled with CMake and clang-cl, using the full little-endian data archive shipped
in the checksum-verified ICU release. No Unix shell or make is needed for the bootstrap.
LLVM headers use a directory junction, which needs neither administrator privileges nor
Developer Mode. Use a short checkout path and enable Git long-path support if necessary.

Builds default to four Cargo jobs. Bootstrap accepts `--jobs 1` through `--jobs 4`
and applies that limit to Ninja and nested Cargo. Rust archive compilation finishes
before the native C++ phase, so the two worker pools do not overlap. Bootstrap
automatically uses the Windows supervisor; use `run_build.py` for other Cargo commands.
The supervisor allows only one supervised build at a time, keeps all descendants in a
Windows Job Object, and cancels the entire job at 85% physical memory or 90% commit usage.
It samples once per second into `target/build-resources.jsonl`. It preserves build
artifacts so the same command resumes incrementally after cancellation. This is a
sampled cutoff, not a hard memory quota. Do not run competing unsupervised builds.

The Windows conformance runner terminates each failed child only once, even if it keeps
writing after exceeding the output limit. Its termination utility has a five-second
deadline and is reaped before the runner advances. Previously, each further output
chunk could launch another `taskkill.exe`, causing unbounded cleanup process creation
during the flood self-test. Cancellation regression tests simulate sustained output
without launching real processes. Supervisor tests simulate the memory cutoff and
verify Windows Job Object descendant termination without allocating excessive memory.

The LibCore adapter continues to dispatch timers and deferred events through Tokio.
LibCore's Windows I/O loop does not replace Tuki's scheduler. Existing LibJS limitations
below apply on Windows too. CI covers Windows debug/release, default/JavaScript-only,
minimal core, individual extensions, runtime conformance, WPT, and Node comparisons.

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
