# LibJS migration stabilization

The migration now enforces value ownership in the Rust API. Persistent handles and
exceptions can safely outlive their VM, ordinary handles remain rooted in Rust containers,
and synchronous module loading rejects unknown engine statuses before linking. The
Ladybird pin remains `6a723286c2e4fe07ae6b2029812530e47e8799e7`; no engine sources were
patched. PR #1 must remain unmerged until native Linux CI finishes successfully.

## Value ownership

Each cell-bearing handle owns a shared root registered with its VM. Converting a handle
to another wrapper shares that root. Dropping the last handle unregisters it. VM shutdown
revokes all remaining roots before destroying the heap, including externally retained
handles and handles leaked with `std::mem::forget`.

`Persistent::restore`, exception restoration, conversions, property writes, calls, promise
settlement, exports, and callback scheduling check the owning VM. A stale or foreign handle
cannot restore a raw engine value into another VM. Handles implement `Clone` rather than
`Copy`; `Persistent::value` and promise settlement now return checked results.

Native state stays rooted while borrowed. Re-entry reports a borrow conflict instead of
panicking or releasing the borrowed object. Function calls release argument-list borrows
before invoking JavaScript. Context-bound handles remain unable to cross threads or escape
their context lifetime. Persistent handles do not keep a VM alive.

Built-in module factories return opaque, rooted `ModuleRecord` handles instead of raw
engine pointers. These handles also enforce their context lifetime and VM ownership.

Regression tests cover restoration after shutdown, a replacement VM, cross-VM conversions
and calls, heap-stored wrappers during collection without stack scanning, forgotten handles,
callback re-entry, and 20,000 native destructors running on their owning thread. Existing
multiple-VM, cancellation, module-cycle subprocess, and native-operation tests remain.

## Build and CI

The build and CI fixes address these problems:

- Ubuntu 24.04 provides CMake 3.28, while the pinned sources require at least 3.30. CI
  installs CMake 3.31.6 and Clang 22.
- Some jobs hit Rustup conflicts while installing missing formatter/linter components.
  Every job now installs rustfmt and Clippy explicitly before native compilation.
- Git's Cargo-output ignore rule excluded the resolver fixture's package named `target`.
  Its manifest is now tracked, with a narrow ignore exception. The unchanged error-code
  assertions pass from a checkout containing only tracked test files.
- The Linux component runner exhausted its disk while building feature combinations.
  CI disables incremental compilation and uses level 1 Rust debug information, retaining
  backtrace source locations while avoiding full type-level debug data in every binary.
  Component jobs also discard completed package artifacts between feature combinations,
  while retaining shared engine dependencies. Reduced debug data alone did not keep the
  final combined-extension build within the runner's disk limit.
  Workspace jobs likewise release core, runtime, and CLI test artifacts before building
  the standalone CLI, whose feature graph differs from the workspace test graph.
- Python represented native source fingerprints as tuples, which became lists after JSON
  serialization. The comparison always missed the cache. The configuration now survives
  an exact JSON round trip, with regression tests for reuse and changed inputs.
- Cargo used source timestamps to validate archives, which rejects valid restored builds
  after a fresh checkout. It now compares exact source contents, including added and
  removed inputs.

CI cache keys include the complete native configuration, including compiler and CMake
versions. Successful native builds are cached before the test suites execute. Cargo uses
`--no-fail-fast`; independent Rust, JavaScript, WPT, differential, and npm suites continue
when an earlier suite fails, provided their build succeeded. Failures still fail the job.
Windows jobs are deferred rather than reported as allowed failures.

## Remaining conformance differences

Assertions remain in place. `tests/libjs-expectations.json` accepts only exact recorded
exit statuses, signals, output, and test records, with temporary/repository file URL prefixes
and line endings normalized. A changed failure, timeout, abort, or unexpected pass fails
validation. The Rust crypto test likewise requires its exact pinned-engine exception.

The remaining differences are:

- Top-level await settlement reads a replaced `Promise.prototype.then`. The pinned engine
  implements module execution using an async function, then resolves another capability
  with that function's promise. The ordinary async filesystem callback and Web Crypto
  tests pass separately. The module-level tests retain the failing assertions.
- Unknown import attribute names are rejected before the host loading hook, without
  Node's `ERR_IMPORT_ATTRIBUTE_UNSUPPORTED` code. Unsupported attribute values and other
  package/JSON checks remain covered normally.
- The structured engine traceback omits `JSON.parse`'s native frame.
- LibJS exposes no heap statistics. The positive heap-usage assertion is a separate
  expected failure, so all other process timing and memory assertions still execute.

See [the engine limitations](libjs.md#known-libjs-limitations) for affected tests. The
pre-existing WPT quota-error and npm `structuredClone` expectations remain unchanged.

## Sustained memory

Measurements used an Apple M5, 10 logical CPUs, 24 GiB RAM, macOS 27.0.1, Rust 1.98.0,
and release CLI binaries. Each batch allocates 50,000 records containing two-element
arrays, drops the batch, waits five milliseconds, and samples `process.memoryUsage().rss`.
No collection is forced. LibGC logging and `vmmap` are diagnostic instrumentation, so
these runs are not throughput comparisons. JIT thresholds and collector policy were not
changed.

The final implementation ran 10,000 batches, or 500 million records plus their arrays:

| Observation                                 |                         Result |
| ------------------------------------------- | -----------------------------: |
| RSS after the first batch                   |                      25.42 MiB |
| Peak sampled RSS                            |                      76.88 MiB |
| RSS after batch 10,000                      |                      76.03 MiB |
| RSS after 20 seconds idle                   |                      76.52 MiB |
| Physical footprint after 19 seconds idle    |                       11.4 MiB |
| Live cells after the idle-policy collection |                      312.6 KiB |
| Live external allocations after that sweep  |                   About 92 KiB |
| JIT mapping containing all recorded code    | 1 MiB virtual, 32 KiB resident |

RSS occupied a narrow range after warmup. Across batches 2,001 through 7,000 it stayed
between 76.69 and 76.86 MiB; it later fell and ended at 76.03 MiB. The final idle collection
and incremental sweep ran through the production LibCore adapter while the script waited.
The destruction collection reported zero remaining heap blocks.

The growth is mainly allocator residency, not a retained graph proportional to the number
of batches. The pinned allocator delays page discard, reuses freed blocks, and uses
`MADV_FREE_REUSABLE` on macOS. Those pages can remain resident while excluded from the
physical footprint. RSS therefore need not fall immediately when objects are collected.
The final mapping report separately showed about 2 MiB allocated in native malloc zones
and 3 MiB of fragmentation.

Three 3,000-batch repetitions with the same earlier safe-handle binary had JIT enabled.
Three controls used that same binary with only JIT execution disabled:

| Mode         |     Peak RSS across runs | Idle physical footprint across runs |
| ------------ | -----------------------: | ----------------------------------: |
| JIT enabled  |  75.62, 77.41, 82.41 MiB |                10.4, 10.6, 10.6 MiB |
| JIT disabled | 307.16, 92.33, 89.00 MiB |                21.7, 10.0, 10.9 MiB |

Disabling JIT does not remove the growth. The enabled run's recorded code occupied only
32 KiB of its executable mapping. The disabled control changes execution pace, so the
on/off RSS difference must not be interpreted as an exact JIT memory cost.

A separate diagnostic run during compilation reached 264.3 MiB RSS and fell below 19 MiB
when idle. Its raw data is retained, but it is excluded from the timing comparison. These
results show a plateau for the long workload and substantial variation in resident-page
retention. They do not establish a general RSS ceiling for arbitrary programs.

[Raw samples and compressed collector/mapping logs](benchmarks/migration-stabilization/)
and the [interactive memory plot](benchmarks/migration-stabilization/memory.html) are
included. Each result records the executable SHA-256 and instrumentation settings.

Reproduce with a release binary, using a new output directory for each invocation:

```sh
cargo build -p tuki-cli --release
python3 examples/bench/libjs_memory.py \
  --runtime target/release/tuki --rounds 10000 --idle-seconds 20 \
  --output /tmp/tuki-memory-final-unique

python3 examples/bench/libjs_memory.py \
  --runtime target/release/tuki --rounds 3000 --idle-seconds 15 --jit off \
  --output /tmp/tuki-memory-control-unique
```

## Cost of enforcing roots

Nine interleaved release-process repetitions compared the original migration binary from
`8caa431` with the shared-root implementation, before the module-factory handle change.
Both used default JIT settings and
the same workloads. The task-owned Linux build container was paused during these timings.
The raw data includes every sample, including outliers.

| Workload                                  |      Before median, range |         After median, range |
| ----------------------------------------- | ------------------------: | --------------------------: |
| Synchronous operations, complete process  | 951.78 ms, 936.99-1073.16 | 1033.44 ms, 1021.42-1960.79 |
| Asynchronous operations, complete process |  119.96 ms, 118.35-126.86 |    123.72 ms, 120.69-128.92 |
| Promise workload, complete process        |   109.53 ms, 85.51-127.08 |     125.72 ms, 88.78-175.90 |

The synchronous workload's median increased 8.6%. Its warmed 20,000-call `process.hrtime()`
batch increased from 2.72 to 4.31 ms, reflecting the cost of rooting returned arrays.
Random-fill batches increased from 24.26 to 25.54 ms and byte-length batches from 19.51 to
20.71 ms. Promise timings have substantial overlapping variability; their process median
alone does not establish a stable regression. This change prioritizes enforced ownership.

[Timing samples, variability, binary hashes, and configuration](benchmarks/migration-stabilization/ownership-final/)
are included. The initial implementation's additional duplicate-root costs are retained
in `ownership-initial` as well.

```sh
python3 examples/bench/engine_comparison.py \
  --binary before=/path/to/8caa431/tuki --binary after=target/release/tuki \
  --rounds 9 --only sync-op-calls --only async-op-calls --only promises \
  --output /tmp/tuki-root-cost-unique
```

## Validation status

Native macOS validation covers workspace tests in debug and release, both TypeScript
configurations, minimal core and individual extensions, selected runtime compositions,
strict Clippy, formatting, TypeScript checking, runner self-tests, and native-cache tests.
The default JavaScript suite has 157 passes, six exact expected failures, and one skip.
The JavaScript-only suite has 148 passes, five expected failures, and one skip. Differential
results are 26 passes and one exact expected failure; WPT has 44 passes and nine existing
expected failures; npm has 43 passes and one existing expected failure.

Linux x86-64 debug compilation and workspace tests pass under Docker's Rosetta emulation.
The debug JavaScript, differential, WPT, and npm suites also pass with the recorded
expectations.
Linux release and JavaScript-only validation, and hosted native Linux/macOS CI, are still
being completed. Emulated execution is not native x86-64 validation. Windows remains
deferred. Do not merge PR #1 while these native CI results are pending.
