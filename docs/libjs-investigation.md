# LibJS embedding investigation

Investigated on December 11, 2026, at Ladybird revision
[`6a723286c2e4fe07ae6b2029812530e47e8799e7`](https://github.com/LadybirdBrowser/ladybird/tree/6a723286c2e4fe07ae6b2029812530e47e8799e7).
Tuki's baseline was `14b093cb279e3c103ed0623a216ae3ed9eeef03425cb6753b52c6ec4bc6d1dd8`.

## Recommendation

Do not migrate at this pin under the strict requirement that all GC maintenance runs
on the VM thread. The external LibCore adapter resolves timer delivery and idle sweeping,
but LibGC itself starts parallel marking helpers and a global background decommit worker.
There is no exposed policy to move all of that work to the owner. A small external
adapter cannot override those internal scheduling decisions.

An engine fork is still avoidable if upstream accepts an owner-thread collector policy.
Its implementation is bounded by existing serial-marking and immediate-decommit paths,
but it has not been implemented or accepted. Keep QuickJS until that requirement and the
release-platform/compatibility gates below are resolved. Structured source positions and
TypeScript mapping already work without an engine patch.

This is not yet a release-ready replacement for QuickJS. Windows and macOS x86-64
execution remain unverified. Full CallSite compatibility, captured function identity,
`Error.captureStackTrace()` behavior and the production module/termination adapters
still need explicit work or compatibility decisions. Future LibWeb integration has
additional host ownership and synchronous-wait constraints.

Tuki continues to use QuickJS as its only runtime engine. Production Cargo dependencies,
macros, extensions, runtime tests and expected-failure lists are unchanged. The two
[standalone probes](../tools/libjs-probe/README.md) are outside the Cargo workspace.
They are not Tuki backends or a new engine abstraction.

## LibCore and Tokio integration

The pinned
[`EventLoopManager` and `EventLoopImplementation`](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibCore/EventLoopImplementation.h)
separate event scheduling from dispatch. The manager installs once per process and
creates implementations associated with each thread's event queue. Its interface
includes timer registration/cancellation, notification readiness, signals and wakeups.
The implementation provides `exec`, `pump`, `quit`, `wake` and deferred invocation.
This is the interface at the pinned revision, including nanosecond `AK::Duration`
intervals and timer generations.

The existing
[Qt adapter](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/UI/Qt/EventLoopImplementationQt.cpp)
already delegates scheduling to an external host. It keeps weak receiver references
and timer generations and dispatches `TimerEvent` on the receiving thread. The probe
uses the same dispatch contract in [CoreTokio.cpp](../tools/libjs-probe/native/CoreTokio.cpp).
This bridge concerns LibCore only. All JavaScript embedding uses `libjs_rust::api`.

The [Rust adapter](../tools/libjs-probe/adapter.rs) maintains timer IDs and an ordered
deadline set. It arms one Tokio sleep for the nearest deadline and waits on a Tokio
`Notify` for changes or posted events. Cancellation removes the deadline immediately.
Repeating timers coalesce missed periods instead of accumulating a callback backlog.
Dispatch handles at most 64 due timers per batch and releases Rust state borrows before
calling C++ or JavaScript. There are no periodic host GC calls, unconditional yields,
background polling threads or second OS event loop. The `Core::EventLoop` object exists
to supply Core's thread context; its `exec()` never runs.

`did_post_event()` has no destination queue argument. A cross-thread post therefore
notifies the registered owning-thread endpoints. Only the notification crosses threads;
receivers, JavaScript and adapter-dispatched collector callbacks stay on their owner. A registry lock
protects wake-context lifetimes. This broadcast is an interface limitation, not a timer
wake on every VM. A destination-aware upstream wake callback could avoid unnecessary
notifications in a host with many VM threads.

### GC invariants and destruction

LibGC's existing heap code schedules incremental sweeping, idle collection, compaction
and allocator release through `Core::Timer`. The adapter dispatches these timers without
changing their policy. It does not disable incremental sweeping, bypass collection
deferral or call the collector from a Tokio worker. The owning thread retains upstream
stack scanning and rooting behavior. Retained native values use traced `EmbedderClass`
state, `GcRefCell`, `Root` or `CellRoot`; no context or state borrow crosses an await.

Embedder classes containing the host promise queue and test native cells explicitly use
`traced_on_owner_thread_only()`. This protects host tracing callbacks as well as the
observed destructor calls. It does not force the rest of the engine's marking work onto
the owner thread.

Each heap owns its maintenance timers. Dropping the VM stops and unregisters them.
Weak receivers plus timer generations reject stale delivery. The adapter outlives all
VMs and receivers, revokes the Core loop's cross-thread reference, releases its thread
queue and removes its registry entry before freeing Rust callback contexts.

This does not automatically cancel arbitrary user callbacks that capture raw VM
pointers. Hosts must cancel their work and release queued GC roots while the heap is
alive. `EventReceiver::deferred_invoke()` can retain its receiver strongly. The probe's
cross-thread test uses a weak capture; the tested collector callbacks use heap-owned timers.
LibWeb's agent shutdown similarly disarms work and drains retained event captures
before releasing its VM. A production Tuki adapter must retain its current explicit
operation cancellation and shutdown order.

### Internal GC workers are a separate requirement

Source inspection of the pinned
[Heap.cpp](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibGC/Heap.cpp)
shows parallel marking enabled when collected heap blocks total at least 8 MiB. The Rust
marker runs a helper pool and returns owner-only cells to the collecting thread. Sweeping
and native destruction remain on the owner, but not every mark operation does.
`LIBGC_MARKER_THREADS=1` disables marking helpers through a process-wide count cached
on first use. This is a source-inspected configuration knob, not a per-VM Rust API.
It was not set in the benchmarks and does not disable the decommit worker.

The Rust
[block pool](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibGC/Rust/src/block_pool.rs)
also owns `DecommitWorker`. Sweeping wakes it to discard freed pages. It delays processing
by 500 ms, uses timed condition-variable waits while cold blocks remain, and on Linux can
prepare a future heap-region chunk. It keeps `Arc<BlockPool>` references rather than VM
pointers; pool destruction deregisters pending work, and a snapshot may safely finish
releasing empty blocks after the VM is gone. This is not a callback into a destroyed VM.
It is nevertheless background collector maintenance outside Tokio.

The adapter introduces no polling. That statement does not mean the upstream collector
has no independent timed worker. The existing `set_cold_block_age_for_testing` changes a
worker delay; it does not eliminate the worker. Setting the marker count to one only
resolves marking. Disabling incremental sweeping also leaves decommit scheduling intact. No supported per-heap or
process policy disabling both was found in the public Rust API or the C++ heap interface.
The strict all-maintenance-on-owner requirement therefore remains unmet. The successful
GC probes prove idle sweeping, rooting and cancellation, not that stronger claim.

A proposed upstream change would add an explicit collector execution policy, exposed
through Rust VM/heap creation before allocation. In owner-thread mode it would:

- Set `MarkRequest.parallel` to false, including heap-group collections containing an
  owner-only heap. Reuse the current serial marker rather than adding another collector.
- Pass an execution policy into `BlockAllocator` and Rust block-pool creation. Reuse
  `defer_decommit=false` for owner-thread page reclamation and avoid worker registration
  and wakeups for those pools.
- Suppress background chunk-preparation requests for owner-only allocation paths. Any
  retained-block aging must run through existing owner-thread Core maintenance, scheduled
  only when pending, or be reclaimed immediately with the documented cost.
- Keep default browser behavior unchanged. Define how policy interacts with process-wide
  heap-region preparation and mixed-policy heaps before exposing it as per-VM isolation.
- Test large heaps above the parallel-mark threshold, owner-thread trace/destructor
  callbacks, absence of collector worker creation in an owner-only process, mixed heaps,
  idle reclamation, pool lifetime and shutdown. Test the Rust API as well as the native
  implementation.

Likely implementation files are `LibGC/Heap.{h,cpp}`, `BlockAllocator.{h,cpp}`, Rust
`block_pool.rs` and its C ABI, plus Rust heap/VM creation options. Existing serial marking
and immediate page discard make this a focused policy contribution rather than a new GC
algorithm. The shared region and mixed-policy semantics still need upstream review; its
size and acceptability are not verified by a patch. No such patch is maintained here.

### Scope of the adapter

Timer registration, cancellation, deferred dispatch, cross-thread wakeups, owning-thread
execution and timer-driven collector maintenance are implemented and tested. Standalone execution does not
need Core notifier, signal or process APIs. The probe rejects unsupported notifier and
signal use and fails on blocking `pump(WaitForEvents)` instead of spinning. It is not a
complete LibWeb I/O adapter.

Future notifier integration can register file descriptors with Tokio readiness and
post generation-checked callbacks to the owner. That work belongs in this host adapter,
not in Tuki's Node extension. LibWeb's synchronous `spin_until` paths require an additional
threading decision, discussed below. They must not be implemented by nesting a Tokio
`block_on` on the same runtime thread or by repeatedly calling a nonblocking pump.

## GC validation

The `gc-validate` probe fails on incorrect rooting, incomplete idle sweeping, wrong-thread
destruction, outstanding timers after VM destruction or excessive retention within its
bounded allocation run. It tests actual asynchronous maintenance after requesting a
collection, rather than counting VM teardown as a successful collection.

On macOS AArch64, the final release probe verified:

- 10,000 unreachable native cells invoked their Rust destructors before VM destruction,
  including 5,000 while a top-level-await module was suspended on a host promise.
- A `CellRoot` and a native cell reachable through a JavaScript function survived
  collection. Both were reclaimed after their roots were released. The suspended module
  resumed with the expected result.
- Two VMs on one thread collected independently. Dropping the first did not interrupt
  the second. Two additional owning threads each collected 4,000 cells with no destructor
  running on another thread.
- A further 300,000 rooted native cells survived a collection with more than 8 MiB of
  native cell storage, then all were reclaimed after releasing their roots. Explicit
  owner-only class metadata kept native trace and destructor callbacks on the owner.
  This does not disable internal marking helpers.
- Destruction cancelled both outstanding heap timers. Waiting another 350 ms dispatched
  zero callbacks for the destroyed VM. Receiver cancellation and destruction also prevented
  stale timer/deferred work from invoking the receiver.
- 24 allocation/collection cycles reclaimed all 480,000 native cells. RSS stabilized at
  about 16.4 MiB; the last eight samples had zero spread in this run. This bounded test
  detects the observed unswept-cell problem; it is not a proof against every possible leak.
- A 1.504-second empty-adapter interval used 0.000137 CPU seconds, dispatched zero timer
  callbacks and entered its notification/deadline wait twice. One consumed a previously
  posted notification. There is no polling interval to tune.

The normal live-VM idle benchmark separately measures upstream maintenance and its CPU
cost. Low CPU in an adapter without a VM alone would not demonstrate collector progress.
Raw GC resource samples and structured stack observations are retained with the results.

## Structured stacks and TypeScript

The public Rust API already exposes `Object::error_data()`, saved traceback iteration,
function names, cached source ranges and `source_position()`. LibJS captures these at
error creation, so later stack access need not inspect the current execution stack or
parse a formatted string. The source range retains the code needed to resolve positions.
See [ErrorData](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibJS/Rust/src/runtime/error_data.rs)
and the [Rust API exports](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibJS/Rust/src/api.rs).

The optional [stack probe](../tools/libjs-probe/stack_main.rs) uses Tuki's existing Oxc
transpiler and `oxc_sourcemap`. A small JavaScript layer supplies `Error.prepareStackTrace`
and CallSite objects. It reads structured frames through a private Rust native function,
caches formatter results and formats default stacks from captured frame data. It filters
internal frames by canonical module filename, including the adjacent loader native frame.
Custom formatters still receive internal frames.

LibJS's source columns count Unicode scalar values. Source maps count UTF-16 code units.
The probe converts generated columns before lookup, then converts source-map zero-based
positions to one-based CallSite positions. A TypeScript fixture with an astral character
before `new Error()` maps to the expected original line 3, column 19. After capture, the
probe drops the generated source string, requests GC, dispatches idle maintenance, captures
another error and only then accesses the saved error's stack. Names and source positions
remain correct. A native `Array.prototype.map` frame is identified without text parsing.
Changing CallSite prototype methods does not corrupt default formatting, and repeated
stack reads call the custom formatter once.

### Compatibility decisions

The experimental CallSite implementation covers filenames, function names, positions,
`isNative` and formatting. It does not implement `getFunction()` or claim the full
V8 API. Production tests have not been replaced by probe assertions.
In particular:

- Saved LibJS frames do not retain their function object. Tuki currently exposes this
  identity through QuickJS CallSites. Function identity cannot be reconstructed from a
  name. Deferring `getFunction()` needs an explicit compatibility decision.
- Absence of a source range identifies native/builtin frames, but an unnamed host entry
  context also lacks a range. A saved `FrameKind` would distinguish that context from an
  actual native call more precisely. JavaScript-implemented builtins intentionally follow
  upstream visibility rules. Their categorization needs compatibility tests.
- LibJS's native `Error.captureStackTrace(target, constructorOpt)` immediately installs a
  string data property on an arbitrary object. It does not preserve structured data there
  for a later custom formatter. Replacing only `Error.prototype.stack` does not fix it.
- `constructorOpt` frame trimming, strict-mode identity restrictions, `getThis`, eval,
  async frames, stack descriptors, stack limits, builtin-thrown errors and cross-realm
  behavior need explicit parity validation. The probe does not claim to implement them.

The existing `stack-mapping-uses-captured-callsite-methods` and CommonJS internal-frame
contracts remain applicable. No assertion or expected failure was weakened. The essential
source-map path is feasible today; a full compatible replacement needs a deliberate
implementation and tests rather than treating every missing V8 method as an engine fork.

### Possible upstream contributions

No new stack API is required for the mapped-error probe. A focused contribution could
make embedding less dependent on public runtime structs:

1. Expose an immutable saved-frame view with filename, one-based line, UTF-16 column,
   function name and `FrameKind::{JavaScript, Native, HostContext}`. Preserve original
   capture data and existing script-visible frame filtering. Test delayed reads after GC,
   astral characters, native frames and visibility across realms.
2. Re-export `SkippedFrames` from `libjs_rust::api` and add
   `ErrorDataCell::capture_skipping(vm, skipped_frames)`. `ErrorData::new_skipping`
   already implements frame skipping, constructor identity search and realm filtering;
   the missing part is a convenient rooted-cell entrypoint through the public API.
   Tuki could retain that cell in the target's traced stack getter and format it lazily,
   without adding an engine slot to arbitrary objects or calling the eager string
   formatter. Extensibility/descriptor validation and formatter caching remain host
   responsibilities. Test ordinary targets, constructorOpt, realm visibility and GC.
   This is a public re-export and a small wrapper around existing capture logic.
3. If function identity is accepted upstream, retain an optional traced function reference
   in each saved frame, updating compact-frame storage and its GC visitor. Apply strict-mode
   and realm visibility restrictions before exposing it. Retention can keep closures and
   captured environments alive, so this is a separate behavioral/memory design decision,
   not a build patch. Its implementation scope exceeds a new getter alone.

## Standalone build and distribution

The executable does not link LibWeb, its generated bindings or the browser application.
The [external CMake entrypoint](../tools/libjs-probe/native/CMakeLists.txt) reuses upstream
compiler/target helpers and selects AK, LibCore, LibThreading, LibGC, LibTextCodec and
LibUnicode. Cargo supplies their Rust implementation crates and LibJS through one
consistent dependency graph. Linking separate Rust static archives would duplicate
runtime/Unicode exports; the probe avoids that arrangement.

Native requirements are ICU 78.3, simdutf 9.3.3, mimalloc 2.2.7, fast_float 8.3.3 and
zmij 1.2. Downloads have SHA-256 checksums. LLVM libc math headers are pinned to
`e54169423e7ee5d8b41c2f1b6f7a59000c901ee0`. The only applied dependency patch is Ladybird's
existing `001-explicit-array-sizes.patch` for zmij under Clang 19. No Ladybird source
patch is applied. The harness uses mimalloc's ordinary static configuration rather than
Ladybird's browser tuning patches.

Use upstream's Rust 1.98.0 for Cargo and CMake's Cargo subprocesses. Newer installed
1.99.1 and 1.100.1 toolchains fail upstream's warnings-as-errors build on deprecated
`Atomic::fetch_update` use. Native compilation needs C++23, a C compiler/assembler,
CMake 3.30 or newer, Git and Python. Verified compilers were Apple Clang 21/Xcode 27.2
and Debian Clang/LLD 19.1.7. Make works; Ninja is optional. ELF linking needs correct
Rust/C++ archive back-reference handling. LLD works for the separate native archives;
the initial GNU ld link order did not. No undefined-symbol suppression is used on Linux.
The macOS upstream-style weak assertion-handler import remains in the harness.

Static ICU, simdutf, mimalloc and zmij link successfully on macOS. `otool -L` shows only
system libraries/frameworks: libc++, libiconv, libSystem, libobjc, CoreFoundation,
CoreGraphics, CoreLocation, CoreServices, Foundation and IOSurface. ICU is built from
source for the intended deployment target. The installed Homebrew ICU static objects
were built for macOS 26, so using them would silently raise the release floor.

A hardened macOS application also needs its JIT entitlement/signing policy. Upstream's
helper-process configuration adds `com.apple.security.cs.allow-jit`; the JIT uses
`MAP_JIT` and write protection on Apple Silicon. The command-line probe is not a
notarized or hardened application distribution test.

### Platform evidence

| Platform       | Evidence at this pin                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS AArch64  | Native M5 execution: release build, GC/stack probes, JIT entry and seven-round benchmarks. macOS 27.0.1 only.                                     |
| macOS x86-64   | Source inspection only. Rosetta execution was unavailable; no cross-build or native run.                                                          |
| Linux AArch64  | Compiled and executed in a native-architecture Debian 13.6 Docker VM on the M5. GC probe and normal-threshold JIT entry passed.                   |
| Linux x86-64   | Compiled and executed under Docker's x86-64 emulation. GC probe and normal-threshold JIT entry passed. Native x86-64 hardware remains unverified. |
| Windows x86-64 | Source inspection only. No native host, build or execution.                                                                                       |

Upstream enables the JIT on macOS/Linux x86-64 and AArch64 and Windows x86-64. The
interpreter requires a 64-bit little-endian host/target. Those source branches do not
establish execution compatibility. The portable CMake CPU setting chooses `apple-m1`,
`armv8.2-a` or `x86-64-v2`; the last requires SSE4.2/POPCNT-class hardware. These are CPU
floors in addition to operating-system requirements.

The macOS deployment target is 14.4, but execution on 14.4 has not been tested. Linux
containers use Debian 13/glibc 2.41. A portable release needs a selected older sysroot
and a symbol-version audit, followed by execution on that oldest supported system.
Upstream enables packed relative relocations when building with glibc 2.36 or newer,
which can add a loader requirement. Static third-party libraries do not remove glibc,
C++ runtime, pthread, math or dynamic-loader requirements. Both Linux executable symbol audits require `GLIBC_2.38`, `GLIBCXX_3.4.30` and
`CXXABI_1.3.9`. Execution was verified only in the newer Debian container. Their
remaining shared dependencies are libstdc++, libm, libgcc_s, libc and the ELF loader.
ICU and simdutf are static. The AArch64 executable is 54,100,488 bytes; x86-64 is
54,498,136 bytes, before optional symbol stripping. These are not portable-release
size or performance comparisons.

Statically linking libstdc++
and libgcc may reduce deployment dependencies; statically linking glibc is not assumed.

Windows needs a native MSVC-compatible Rust target, clang-cl for generated GNU-style
assembly, the Windows SDK, C++ runtime policy and matching native dependency builds.
Upstream's Windows path defines Windows 10 API versions and remains experimental.
There was no Windows host. No Windows compile or execution claim is made, and the
current Unix-oriented external linker script is not a Windows packaging solution.

### Upstream target, cross-compilation and CI

Upstream already defines `LibJSStandalone`, including when its normal C++ wrapper/runtime
is folded into LibWeb. However, the top-level configure still discovers browser graphics
and media dependencies with GUI targets disabled. The Rust-only executable avoids the
wrapper and selects the required native targets externally. It builds without an
installed Ladybird browser; the pinned source checkout is required.

A reasonable build-system contribution is an explicit standalone configure mode that
gates browser-only dependency checks/subdirectories, exposes the existing native closure
and Rust header generation, and adds a Rust embedding smoke target. This should touch
CMake configuration and CI, not GC/JIT internals. It would replace the maintained external
CMake dependency list and test supported native platforms upstream. There is not yet a
published supported standalone Rust SDK/archive with this complete dependency closure.

Cross-compilation is plausible but is not established by `cargo --target` alone. ICU and
C++ dependencies need the target sysroot/toolchain, Rust build scripts and generators
must execute on the host, and macOS/Windows need their SDKs. JIT instruction generation
has explicit target architecture/object-format support. Cross-compilation is not evidence
that resulting binaries run on native Windows or old operating systems.

For GitHub Actions, cache Cargo registries/git sources separately from compiled outputs.
Key native dependency and target caches by OS, architecture, Rust 1.98.0, compiler/SDK,
Ladybird/LLVM revisions, lockfile hashes, dependency versions, deployment/CPU flags and
static/shared configuration. Cache ICU's build/install tree and CMake downloads. Do not
reuse compiled caches between SDKs, architectures or changed flags. Keep host generator
artifacts separate from target artifacts. A native execution matrix is still required;
this investigation does not add or claim a successful release workflow.

Release notices must include Ladybird's BSD-2-Clause and per-file notices, Unicode/ICU,
simdutf's MIT/Apache-2.0 alternatives, mimalloc's MIT notice, fast_float's upstream license
choices, zmij's MIT notice and Rust transitive dependency notices. LLVM libc headers carry
Apache-2.0 with LLVM exceptions and may supply compiled math implementations. Generate
and audit the final distribution's full license inventory, including data and static
libraries, before publication. Production engine metadata/notices remain QuickJS because
no migration occurred.

## Minimal engine benchmarks

Measured on an Apple M5, Mac17,2, 24 GiB RAM, ten cores, macOS 27.0.1. Both
probes use Rust 1.98.0 release builds with `panic=abort`, an `apple-m1` CPU baseline,
the same Tokio version, JavaScript source and numeric native-function semantics.
QuickJS is QuickJS-ng 0.18.0 through rquickjs 0.15.0. LibJS uses the pinned revision,
its default JIT, warmup 8, threshold 400 and asynchronous compiler configuration.
No thresholds, thread limits or JIT hints are tuned for the comparison.

Seven independent processes per engine/case run serially, with engine order alternating
between rounds. Each executes one cold workload call, 25 warmup calls and ten timed
calls. Cold here means first execution in that VM, not an empty filesystem cache.
The warm table reports the median across each process's median total of execution,
promise checkpoint and adapter dispatch. It includes incidental GC when it occurs.
Initialization and realm creation are timed separately, before the same two native
functions are installed. A small script/module validates the result 42 before the
shared workload is loaded. No Tuki builtin, package loader or Node compatibility layer
is initialized. Other investigation builds/tests had stopped before sampling.

| Workload                                   | QuickJS cold ms | LibJS cold ms | QuickJS warm ms | LibJS warm ms |
| ------------------------------------------ | --------------: | ------------: | --------------: | ------------: |
| Integer/Math.imul loop, 500,000 iterations |          13.815 |         1.643 |          10.974 |         0.487 |
| Recursive Fibonacci(22)                    |           0.917 |         0.657 |           0.912 |         0.098 |
| Rust hostAdd, 100,000 calls                |           5.227 |         1.342 |           5.193 |         0.880 |
| Create/settle 10,000 JS promises           |           2.011 |         1.917 |           1.998 |         1.344 |
| Create/settle 10,000 promises in Rust      |           1.868 |         0.692 |           1.866 |         0.256 |
| Enqueue/drain 10,000 promise jobs          |           4.875 |         1.782 |           3.673 |         1.042 |
| 200 x 1,024-byte typed arrays, fill/read   |           6.790 |         0.980 |           6.787 |         0.154 |
| Allocate/link 10,000 objects               |           1.274 |         0.733 |           1.011 |         0.101 |

The integer loop's warm process-median standard deviations were 0.228 ms for QuickJS
and 0.075 ms for LibJS. The corresponding recursive-workload deviations were 0.0088 ms
and 0.00037 ms. Full sample variances, ranges and every warmup/timed call are in the
[raw samples](benchmarks/libjs-2026-12-11/macos-arm64/raw.json) and
[summary](benchmarks/libjs-2026-12-11/macos-arm64/summary.json). Small nanosecond-scale
empty checkpoint measurements approach timer resolution and should not be interpreted
as precise overhead estimates.

In the startup-only case, VM creation medians were 0.045 ms QuickJS and 0.517 ms LibJS;
realm/context creation medians were 0.174 ms and 1.009 ms. The median of their per-process
sum was 0.217 ms versus 1.526 ms. Parent-observed process wall times were 6.09 ms versus
12.76 ms, including process launch, dynamic loading, output and resource measurement.
These are different metrics. Hardware power state and filesystem cache were not forced.
The CPU case's separate cold script medians were 0.051/0.131 ms and module medians
0.016/0.093 ms (QuickJS/LibJS); other raw cases show their variance.

The native-call row corresponds to about 51.9 ns/call QuickJS and 8.80 ns/call LibJS,
including the JavaScript loop and conversion costs. It is not a measurement of a full
Tuki `#[op]` wrapper. Draining 10,000 already-enqueued promise jobs took 0.773 ms versus
0.400 ms at the checkpoint, about 12.9/25.0 million jobs per second. Promise allocation
and enqueue time are separate execution fields in the raw data. Both probes verify
returned and queued-job checksums.

For the object workload, an explicit collection request took 0.0133 ms QuickJS versus
0.210 ms LibJS. All 10,000 FinalizationRegistry targets were observed finalized after
0.186 ms versus 15.898 ms. LibJS completion includes waiting for its normal incremental
sweep timer; it is wall latency, not 15.898 ms of CPU. The adapter waits for actual Core
work and then runs finalization jobs. It does not periodically collect or poll the count.

### JIT evidence and warmup

A separate normal-threshold run of the same CPU benchmark recorded `compile: 1`,
`graph.loop: 1` and `osr-entry: 1`, proving generated code was entered rather than merely
emitted. Coverage diagnostics were disabled for all timed samples. Linux AArch64 and
emulated x86-64 also recorded compilation and OSR entry. The measured CPU workload's
LibJS cold median was 1.643 ms, its first post-cold warmup-call median 0.489 ms, and its
measured warm median 0.487 ms. Every intermediate warmup sample is retained. Coverage
covers the workload run, rather than sampling each individual warm call.

A separate macOS diagnostic reads cumulative CPU counters on threads named `LibJS JIT`
after calls 1, 26 and 36, without changing JIT settings or periodically sampling. Across
seven fresh processes, compiler-worker CPU had a median of 0.213 ms, range 0.185 to
1.097 ms and sample variance 111,105,666,667 ns squared. The single compiler worker had
finished by the first observation in these samples. This includes worker bookkeeping
and excludes snapshot creation, code installation and other VM-thread tiering work.
It is not exact total compiler cost. The cold-to-warm difference also contains interpreter
feedback and OSR work and must not be labeled isolated compilation overhead. Exact
phase attribution would need upstream timing counters or a separate profiler study.
The [diagnostic samples](benchmarks/libjs-2026-12-11/macos-arm64/jit-cost.json) retain
these boundaries. Thread CPU units follow the macOS `proc_pidinfo` counters.

### Resources and distribution size

The startup-only resident/peak RSS medians were 2.56 MiB QuickJS and 11.70 MiB LibJS.
After CPU warmup they were 2.98 MiB and 15.55 MiB. The 36-call JS-promise workload
retained 2.97 MiB versus 93.52 MiB at its final observation; promise jobs retained
10.42 MiB versus 92.30 MiB. These are process RSS observations, not live JavaScript
heap sizes or a promise that memory falls immediately after each batch. Peak RSS and
final resident readings are both recorded per sample. The longer GC retention probe
separately demonstrates a plateau across repeated collections.

During the two-second live-VM idle case, median CPU was 0.000045 seconds QuickJS and
0.000081 seconds LibJS, approximately 0.0023% and 0.0041% of one CPU. Both dispatched
zero timer callbacks in that already-quiescent interval. This agrees with a sleeping
adapter; the separate allocation probe establishes that scheduled GC actually progresses.

The release executable payload is 1,835,568 bytes (1.75 MiB) QuickJS versus 50,534,240
bytes (48.19 MiB) LibJS. All third-party native dependencies are static in the measured
LibJS binary. Required non-system dylib bytes are zero for both, so executable and
uncompressed executable-plus-dylib distribution payload sizes are equal. OS libraries
and frameworks are supplied by macOS. Notices, signatures and a future application's
assets are outside this payload measure. No optional post-build symbol stripping was
performed on either binary. The earlier small LibJS binary linked ICU dynamically;
excluding those libraries would have understated its distribution size.

[Metadata](benchmarks/libjs-2026-12-11/macos-arm64/metadata.json) records compiler/SDK,
Rust versions, hardware, flags, revisions, binary hashes, sizes and complete linkage.
The [chart](benchmarks/libjs-2026-12-11/comparison.html) separates first-call and warm
execution. These minimal-engine results show useful JIT throughput alongside higher
startup and resource costs. They use upstream's normal internal collector workers;
a future strict owner-only GC policy could change these costs and must be remeasured.
They are not complete Tuki runtime benchmarks, nor proof
that module-heavy applications, all npm packages or other architectures improve.

## Future LibWeb integration

The source supports using one LibJS implementation alongside LibWeb, but not attaching
the DOM to any existing ordinary Tuki realm without host initialization.

[`Bindings::initialize_agent`](https://github.com/LadybirdBrowser/ladybird/blob/6a723286c2e4fe07ae6b2029812530e47e8799e7/Libraries/LibWeb/Bindings/MainThreadVM.cpp)
creates and owns the agent's VM. The C++ VM wrapper enforces one wrapper VM per thread
and sets its default heap. The Rust-only multi-VM test does not establish support for
multiple LibWeb VMs on one thread. `create_a_new_javascript_realm` constructs browser-associated
globals, window proxies and settings. There is no existing arbitrary-host-VM adoption
parameter on that initialization path. Rust's `Vm::of_this_thread()` can access the
created VM. The practical direction is for Tuki to initialize its host state and native
operations in LibWeb-created realms, rather than have LibWeb take an independently
initialized Tuki VM. This is source inspection, not an executed LibWeb integration.

LibWeb's Rust microtask queue installs `agent_data` and promise, job callback, rejection,
module import, import-meta and other host hooks. Tuki must not replace these with its
standalone queue or agent state. Realm-associated Tuki state can hold the extension
registry, native resources and source maps while HTML owns browser task/microtask
checkpoints. Native Tokio futures can still return owned results to the VM thread.
Module resolution, private builtin access and `process.nextTick` ordering need explicit
composition with HTML's settings/realm rules. Installing `#[op]` functions is supported
by LibJS, but adopting these ownership rules has not been implemented.

The LibCore adapter is reusable below both hosts. Its manager must be installed before
Core's first use, once per process. It cannot coexist with a separately installed Qt
Core manager in the same process; the host must choose and own that integration. LibWeb also uses Core deferred calls
and synchronous `spin_until`, including paths reached by synchronous web operations.
The pinned `Platform::EventLoopPlugin::spin_until` directly calls Core's blocking pump;
it is not a virtual replacement point that makes those calls asynchronous. The current
probe intentionally cannot run such a path.

One possible external arrangement dedicates the VM thread to dispatch and lets Tokio
schedule readiness/timers on another thread. A synchronous pump can then block on a
wakeable event source while Tokio continues scheduling. JavaScript and GC would still
execute only on their owner. This needs nested-dispatch, microtask and shutdown tests and
may add cross-thread costs. Alternatively, upstream could expose resumable host waits
for selected LibWeb paths. Neither approach is proven here. Adding a second OS event
loop or periodically pumping Core would not meet Tuki's scheduler requirements.

LibWeb owns Web globals and constructors: timers, microtasks, console, encoding, crypto,
DOM exceptions and future URL/fetch APIs must not be overwritten by Tuki equivalents.
Privileged `process`, Buffer, filesystem and Node modules need explicit realm/context
selection, especially for untrusted pages. Reuse the same extension descriptions and
native operation implementations with host-aware installation, rather than maintaining
a browser-specific engine backend or a second Tuki flavor. Shared backing operations
do not imply that browser and Node-facing validation or object identity are interchangeable.

A single process must contain one coherent LibJS/LibGC copy and feature set. Upstream
already folds the C++ LibJS API and Rust runtime into LibWeb to achieve this. Future Cargo
and native linking must preserve that arrangement and the same upstream revision.

LibWeb can be exercised in process through its page/testing helpers; a WebContent process
is not a mandatory parameter to every library call. However, the normal browser supplies
networking, image/font/media, rendering/compositing and service infrastructure, often over
IPC. These dependencies and security boundaries do not disappear when embedding it.
There is one similar-origin window agent per process, workers have their own threads, and
`shut_down_agent()` currently rejects destruction of the main window agent. That agent
is treated as process-lifetime state. A renderer-process model naturally accommodates
this; a repeatedly created/destroyed in-process desktop host would need upstream lifecycle
work whose scope has not been established. Process isolation is an architectural choice
for a desktop product and a practical lifecycle/security boundary, not something this
standalone LibJS probe validates.

## Issue classification and migration gate

| Issue                                                                                | Classification                                                               | Evidence or next action                                                                                                        |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Standalone JIT-enabled Rust VM, realm and native functions                           | Resolved using existing upstream APIs                                        | Release executable uses `libjs_rust::api` without LibWeb.                                                                      |
| GC timer scheduling, idle sweeping, roots and teardown                               | Resolved using an external integration layer                                 | Tokio/LibCore adapter and native destructor tests.                                                                             |
| All GC maintenance on owner, with Tokio as sole scheduler                            | Requiring a small upstream contribution (scope unverified)                   | Parallel marking and DecommitWorker remain internal. Proposed policy reuses serial/immediate paths; implementation unverified. |
| Structured saved-error locations and TypeScript source maps                          | Resolved using existing upstream APIs                                        | Oxc mapping, astral column conversion, delayed access after GC.                                                                |
| `prepareStackTrace`, mapped CallSites and internal filtering                         | Resolved using an external integration layer for tested subset               | Full API parity still requires production integration and tests.                                                               |
| Stable saved-frame view, explicit native/context kind                                | Requiring a small upstream contribution                                      | Source mapping works today; generic native-versus-host-context distinction needs retained frame kind.                          |
| Lazy structured `captureStackTrace` on arbitrary objects                             | Requiring a small upstream contribution or additional external capture layer | Reuse `ErrorData` capture/skip behavior and attach traced data; current prototype getter is insufficient.                      |
| `CallSite.getFunction()` identity                                                    | Compatibility limitation that can reasonably be deferred                     | Explicit decision required; preserving identity needs capture storage/tracing/privacy changes.                                 |
| Full V8 CallSite identity and async/eval semantics                                   | Unverified; potentially substantial engine changes                           | No claim of parity or test relaxation.                                                                                         |
| Supported standalone build entrypoint                                                | Requiring a small upstream build contribution for upstream ownership         | Existing standalone target, dependency gating and Rust smoke CI. External build works today.                                   |
| macOS x86-64, native Linux x86-64, Windows x86-64, oldest OS releases                | Unverified unless explicitly listed otherwise above                          | Native execution and packaging matrix required.                                                                                |
| LibWeb notifier I/O and blocking nested waits                                        | Unverified external host integration work                                    | GC adapter alone is insufficient.                                                                                              |
| Reusing LibWeb-owned VM/realms and host hooks                                        | Existing upstream access APIs; integration unverified                        | Adopt its agent lifecycle and compose per-realm Tuki state.                                                                    |
| Destructible main LibWeb window agent                                                | Unverified upstream lifecycle work                                           | Current shutdown rejects the main agent; do not promise a small patch.                                                         |
| Tuki ops, binary values, module pipeline, synchronous lazy ESM/CommonJS, termination | Unverified migration work                                                    | No production adapters were written. Preserve the existing public contracts.                                                   |

The investigation establishes a route toward avoiding an engine fork, conditional on
an upstream owner-thread GC policy. At this pin the strict collector requirement is still
a migration gate, alongside native release-platform proof and stack compatibility decisions.
A later single-engine migration must retain Tuki's current registry, Oxc pipeline, module
identities, private access controls, promise scheduling and termination semantics. These
probes do not establish complete Tuki compatibility or justify weakening its tests.

## Unchanged QuickJS baseline

The final QuickJS release binary passed the existing baseline after the functional
probe work. [Saved results](benchmarks/libjs-2026-12-11/validation/quickjs-baseline.json)
record the suite counts and Rust test-group results.

| Check                                                   | Result                                                   |
| ------------------------------------------------------- | -------------------------------------------------------- |
| `cargo check --workspace`                               | Passed.                                                  |
| `cargo test --workspace`                                | Passed.                                                  |
| `cargo clippy --workspace --all-targets -- -D warnings` | Passed.                                                  |
| `cargo build -p tuki-cli --release`                     | Passed.                                                  |
| `pnpm typecheck`                                        | Passed.                                                  |
| `pnpm test:harness`                                     | Passed, 26 self-test groups.                             |
| Runtime conformance                                     | 155 files; 160 passes, 1 skip, 1 expected failure.       |
| Node 24.22.1 differential suite                         | 27 passes.                                               |
| Pinned npm smoke suite                                  | 43 passes, 1 expected failure; fixtures installed first. |
| WPT subset                                              | 44 passes, 9 expected failures.                          |

Formatting checks cover the workspace and experimental JavaScript. Experimental Rust
is formatted separately because it is outside the workspace; the C++ bridge uses
clang-format. No LibJS-backed production runtime was built, so these results confirm
the retained QuickJS baseline, not LibJS compatibility with all of Tuki.
