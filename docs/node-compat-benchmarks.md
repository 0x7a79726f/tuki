# Node.js compatibility milestone measurements

Baseline commit: `2acccf5`. Release executables were built from it before this milestone.
The after executables use the milestone working tree. Binary hashes and every sample are in
[the raw results](benchmarks/node-compat.json). `examples/bench/node_compat.py` generates
the fixtures and runs the measurements:

```sh
python3 examples/bench/node_compat.py --before <dir> --after <dir> --output results.json
```

Each directory holds `tuki-typescript` (default features), `tuki-javascript`
(`--no-default-features`), and `minimal` (the `tuki-core` example built with
`--no-default-features`). All were built with `cargo build --release`.

Machine: macOS 27.0.1 arm64. Compiler: rustc 1.99.1 (58cf8f9c3 2026-10-13). Node: v24.22.1.
Each configuration had 5 warmups, 30 timed runs in rotating order, and 5 peak RSS runs.
Wall time includes process creation and startup. Peak RSS includes executable pages and
is not a JavaScript heap figure. Workloads a binary cannot run are recorded as unsupported.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |    8,777,712 |   8,931,008 |  +1.7% |
| JavaScript-only standard CLI |    6,021,104 |   6,188,416 |  +2.8% |
| Minimal core example         |    4,901,120 |   4,923,216 |  +0.5% |

In the JavaScript-only executable, `__text` grew by 78 KB and constant data by 15 KB. The
rest of the file difference is segment page alignment. The growth comes from nine process
operations, CLI argument handling, the settled evaluation cache, stack frame filtering, and
the embedded `process` and bootstrap built-ins.

## Startup

| Workload           | Configuration   | Before ms | After ms | Before RSS MiB | After RSS MiB |
| ------------------ | --------------- | --------: | -------: | -------------: | ------------: |
| Empty `.js` module | TypeScript CLI  |      3.63 |     3.43 |           4.58 |          4.80 |
| Empty `.js` module | JavaScript-only |      3.38 |     3.39 |           4.55 |          4.81 |
| Empty `.js` module | Minimal core    |      2.71 |     2.70 |           3.83 |          3.86 |
| Typed `.ts` module | TypeScript CLI  |      3.99 |     3.72 |           5.88 |          6.05 |

Startup time is unchanged within noise. The before TypeScript samples have standard
deviations of 0.19 ms and 0.46 ms. Peak RSS rose by about 0.25 MiB for the standard
executables. They define two lazy global accessors during bootstrap and map larger
executables. `process` and `Buffer` are not loaded unless used.

## Scheduling and modules

| Workload                         | Before ms | After ms | Before RSS MiB | After RSS MiB | Node ms |
| -------------------------------- | --------: | -------: | -------------: | ------------: | ------: |
| 100,000 chained immediates       |     24.29 |    24.18 |           4.61 |          4.80 |  1174.7 |
| 100,000 queued immediates        |     40.06 |    40.09 |          41.80 |         42.02 |    43.0 |
| 100,000-step promise chain       |     46.63 |    46.51 |          80.23 |         80.52 |    31.0 |
| 100,000 cached `require()` calls |     32.92 |    32.97 |           5.05 |          5.22 |    44.1 |
| 10,000 cached `import()` calls   |    113.60 |   113.67 |           4.72 |          4.92 |    40.2 |

These rows use the TypeScript CLI. The JavaScript-only and minimal executables show the
same pattern. Checkpoints now check the tick queue, and the result is within noise for
every scheduling workload.

## `process.nextTick`

| Workload                          | Tuki ms | Tuki RSS MiB | Node ms | Node RSS MiB |
| --------------------------------- | ------: | -----------: | ------: | -----------: |
| 100,000 recursive ticks           |   19.70 |         5.16 |   32.01 |        53.06 |
| 100,000 queued ticks with an arg. |   28.94 |        25.83 |   40.85 |        84.38 |

There is no baseline, because the earlier runtime had no `nextTick`. Both workloads include
process startup, which is about 3.4 ms for Tuki and 23 ms for Node here. Node is listed for
scale only. It is not a claim about general performance.

## `require()` of ES modules

| Workload                               | Before ms | After ms | Before RSS MiB | After RSS MiB | Node ms |
| -------------------------------------- | --------: | -------: | -------------: | ------------: | ------: |
| 20,000 repeated loads after cache drop |    923.57 |   372.33 |          66.28 |          5.98 |   337.4 |
| 2,000 distinct modules                 |    165.22 |   169.03 |          20.06 |         21.47 |    91.9 |

The repeated workload requires one module with a default export, deletes it from
`require.cache`, and clears `module.children` each time. Before, every call declared two
probe modules that stayed until the runtime ended. Peak RSS was 66 MiB. Now the settled
namespace is reused, peak RSS stays near startup, and the workload is 2.5 times faster.

Loading 2,000 distinct modules is 2.3% slower and uses 1.4 MiB more. That is about 700
bytes per module for the settled result entry. One probe per first load remains because
QuickJS cannot look up or unload modules.

A debug build measured the same retention through `process.memoryUsage().heapUsed`, with
1,000 calls per case, before and after the fix. Repeated `require()` of a named
ESM module retained 3,160 bytes per call before and 1,963 after. A default-export module
retained 4,334 bytes before and 1,965 after. A throwing module retained 3,073 bytes before
and 2,068 after. Repeated top-level await rejections retained 2,654 bytes before caching
them and 2,065 after. The remaining 1,963 bytes are the child `Module` objects that Node
also keeps in `module.children`. A plain CommonJS file retains the same amount. The
regression test in `crates/tuki-runtime/tests/commonjs.rs` compares each case with that
baseline.
