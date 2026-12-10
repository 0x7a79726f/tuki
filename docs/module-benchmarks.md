# Module loading benchmarks

December 10, 2026. macOS arm64, Rust 1.99.1. All executables use the same default
Cargo release profile. The baseline was built from `81c1518` and preserved before
editing. The updated binaries include this module-loading implementation.

## Results

The comparison below reruns the preserved baseline alongside both updated builds.
Timings are median wall-clock process times, including startup. RSS is the median
of separate maximum-resident-set measurements. MiB uses 1,048,576 bytes.

| Measurement                             |      Before | Default | JavaScript-only |
| --------------------------------------- | ----------: | ------: | --------------: |
| Release binary, MiB                     |       3.088 |   7.226 |           3.408 |
| JavaScript startup, ms                  |       2.880 |   2.901 |           2.875 |
| JavaScript startup max RSS, MiB         |       4.031 |   4.281 |           4.172 |
| TypeScript startup, ms                  | Unsupported |   3.363 |     Unsupported |
| TypeScript startup max RSS, MiB         | Unsupported |   5.484 |     Unsupported |
| 100,000 chained immediates, ms          |      27.717 |  28.827 |          28.819 |
| 100,000 chained immediates max RSS, MiB |       4.031 |   4.281 |           4.156 |
| 100,000 queued immediates, ms           |      47.885 |  46.274 |          45.973 |
| 100,000 queued immediates max RSS, MiB  |      41.250 |  41.500 |          41.375 |

The default executable is about 4.14 MiB larger than the baseline. Disabling runtime
TypeScript reduces the updated executable by about 3.82 MiB. The JavaScript-only
build still includes embedded built-in source maps and the native map reader.

In this run, JavaScript startup changed by less than 1%. Chained immediates took
about 4% longer in both updated builds. Queued immediates took about 3-4% less time.
These are observations from one workstation, not evidence of a general performance
improvement. The scheduler was not changed. TypeScript startup has no supported
baseline comparison because the previous runtime could not parse the fixture.

## Method

The script [module_loading.py](../examples/bench/module_loading.py) executes release
binaries directly. Each supported workload receives a capability probe and five
warmup runs, followed by 30 timed runs. Variant order rotates on every timed run.
Five additional RSS runs per workload also rotate order. `/usr/bin/time -l` reports
maximum RSS in bytes on macOS. The script also supports Linux `time -v` output,
but Linux measurements have not been collected.

JavaScript startup executes `void 0;`. TypeScript startup executes a typed constant
and a `void` expression. Both use temporary source files. The scheduling workloads
are the existing, unchanged `examples/bench/immediate.js` and `immediate-batch.js`.
Each process uses the same environment and work. No thread counts, scheduler batch
sizes, compiler optimization settings, or benchmark conditions were adjusted.

```sh
cargo build -p tuki-cli --release
cp target/release/tuki /tmp/tuki-default
cargo build -p tuki-cli --release --no-default-features
cp target/release/tuki /tmp/tuki-javascript-only

python3 examples/bench/module_loading.py \
  --baseline /path/to/preserved-before-tuki \
  --typescript /tmp/tuki-default \
  --javascript-only /tmp/tuki-javascript-only \
  --output /tmp/module-loading.json
```

[Raw comparison samples and executable hashes](benchmarks/module-loading.json)
are included. [Initial pre-edit samples](benchmarks/module-loading-before.json)
are also retained. Those initial baseline medians were 2.761 ms for JavaScript
startup, 26.369 ms for chained immediates, and 43.233 ms for queued immediates.
The table uses the interleaved baseline rerun to reduce time-of-session drift.

## Build and validation notes

- Default and JavaScript-only builds passed all workspace tests in debug and release.
- The existing three Node.js differential tests passed in debug and release.
- Workspace checks, strict Clippy in both feature configurations, and pnpm/Rust
  formatting checks passed.
- The build-script regression test covers removed sources and stale output cleanup.
- A newly discovered malformed built-in was introduced temporarily. Cargo correctly
  failed with the original TypeScript location. The file was then removed.
- A release build with runtime TypeScript disabled succeeded with Node.js, pnpm,
  npm, and tsc absent from `PATH`.
- The JavaScript-only normal dependency tree and executable symbol table contain
  no Oxc parser/transformer or Tuki transpiler. Oxc remains a host build dependency.
- Oxc pins `allocator-api2` to 0.2.21, so Cargo also resolves the shared dependency
  used by rquickjs to that version.

These measurements do not cover large TypeScript graphs, repeated transpilation,
error-heavy workloads, long-lived application memory, or memory retained by many
loaded source maps. RSS includes process and native allocations and is not a heap
profile. No Linux or Windows runtime execution was performed.
