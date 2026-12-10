# Package resolution measurements

Baseline commit: `71984be`. Release executables were copied before modifying the loader.
The after executables use the package resolution working tree. Compiler profiles, scheduler
code, and the existing immediate workloads were unchanged. Binary hashes and all samples
are in [the raw results](benchmarks/package-loading.json).

Machine: macOS-27.0.1-arm64-arm-64bit-Mach-O. Node differential tests used v24.22.1.
Compiler: rustc 1.99.1 (58cf8f9c3 2026-10-13).

Each workload used five warmups, 30 process latency samples, and five peak RSS samples.
Configurations were interleaved with a rotating order. Latency includes process creation
and runtime startup. Peak RSS comes from `/usr/bin/time -l`; it includes executable pages
and is not a JavaScript heap measurement. Binaries were invoked directly.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |    7,494,032 |   8,494,672 | +13.4% |
| JavaScript-only standard CLI |    3,467,328 |   4,494,016 | +29.6% |
| Minimal JavaScript-only core |    2,333,936 |   3,357,824 | +43.9% |

Core now depends on `oxc_resolver` 11.19.1 and `url` 2.5.9. It also uses `serde_json`
for cached package-scope analysis. The lockfile adds 41 packages and removes none.
The resolver and URL implementation account for new code and data in both executable
configurations. The per-instance package option does not remove linked resolver code.
Runtime TypeScript remains optional. The JavaScript-only CLI normal dependency tree
contains no Oxc parser, transformer, code generator, or `tuki-transpiler`. Cargo still
uses the transpiler as a host build dependency for built-ins.

## Startup and graph loading

The JavaScript startup file contains `void 0`. The TypeScript file adds one number
annotation. The graph contains 500 single-export ESM files and one entrypoint that
imports and sums their values. Both executables receive the same generated graph.

| Configuration                | Workload   | Before ms | After ms | Change |
| ---------------------------- | ---------- | --------: | -------: | -----: |
| Standard CLI with TypeScript | javascript |     3.009 |    3.087 |  +2.6% |
| Standard CLI with TypeScript | typescript |     3.001 |    3.133 |  +4.4% |
| Standard CLI with TypeScript | esm_graph  |    13.211 |   17.149 | +29.8% |
| JavaScript-only standard CLI | javascript |     2.896 |    3.053 |  +5.4% |
| JavaScript-only standard CLI | esm_graph  |    13.108 |   17.226 | +31.4% |
| Minimal JavaScript-only core | javascript |     2.409 |    2.508 |  +4.1% |
| Minimal JavaScript-only core | esm_graph  |    12.478 |   16.396 | +31.4% |

The 500-module graph regression remains material. The new path performs directory
validation, URL parsing/conversion, and import.meta object/function construction for
each module. Investigation removed redundant realpath calls for Oxc-resolved packages
and package-scope reads for explicitly formatted modules. Individual remaining costs
have not been isolated with a profiler. No general performance improvement is claimed.

## Peak memory

| Configuration                | Workload   | Before MiB | After MiB |
| ---------------------------- | ---------- | ---------: | --------: |
| Standard CLI with TypeScript | javascript |      4.172 |     4.562 |
| Standard CLI with TypeScript | typescript |      5.391 |     5.844 |
| Standard CLI with TypeScript | esm_graph  |      5.203 |     5.953 |
| Standard CLI with TypeScript | batched    |     41.375 |    41.781 |
| JavaScript-only standard CLI | javascript |      4.078 |     4.328 |
| JavaScript-only standard CLI | esm_graph  |      5.109 |     5.688 |
| JavaScript-only standard CLI | batched    |     41.281 |    41.516 |
| Minimal JavaScript-only core | javascript |      3.375 |     3.656 |
| Minimal JavaScript-only core | esm_graph  |      4.406 |     5.078 |

## Immediate callbacks

Existing sequential and batched workloads each schedule 100,000 immediate callbacks.
Throughput below divides that count by total process time and includes startup overhead.
Minimal core does not install the timer or console extensions.

| Configuration                | Workload   | Before ms | After ms | Before million/s | After million/s |
| ---------------------------- | ---------- | --------: | -------: | ---------------: | --------------: |
| Standard CLI with TypeScript | sequential |    23.214 |   23.525 |            4.308 |           4.251 |
| Standard CLI with TypeScript | batched    |    40.384 |   40.564 |            2.476 |           2.465 |
| JavaScript-only standard CLI | sequential |    23.231 |   23.529 |            4.305 |           4.250 |
| JavaScript-only standard CLI | batched    |    40.304 |   40.366 |            2.481 |           2.477 |

## Package workloads

The nested fixture imports one ESM package whose dependency is installed in its own
node_modules directory. The repeated fixture resolves that package 10,000 times in one
runtime. The baseline and minimal configurations do not support these requests, so there
is no before/after speed comparison for package resolution.

| Configuration                | Workload            | Median ms | Peak RSS MiB |
| ---------------------------- | ------------------- | --------: | -----------: |
| Standard CLI with TypeScript | nested_packages     |     3.153 |        4.875 |
| Standard CLI with TypeScript | repeated_resolution |    18.947 |        4.969 |
| JavaScript-only standard CLI | nested_packages     |     3.070 |        4.656 |
| JavaScript-only standard CLI | repeated_resolution |    19.110 |        4.656 |

## Reproduction

Preserve matching executables as `tuki-typescript`, `tuki-javascript`, and `minimal` in
each comparison directory. Build the CLI with default features and with
`--no-default-features`. Build minimal with
`cargo build -p tuki-core --example minimal --release --no-default-features`.

```sh
python3 examples/bench/package_loading.py \
    --before /path/to/before \
    --after /path/to/after \
    --output docs/benchmarks/package-loading.json
```

## Validation

Workspace checks and strict Clippy passed with default features and without runtime
TypeScript. Workspace tests passed in both debug and release: 145 tests in each default
configuration and 135 in each JavaScript-only configuration. The five opt-in Node
differential tests passed separately in all four configurations. Formatting and
`pnpm typecheck` passed. No package registry installation was used for validation.
Windows execution and real third-party package smoke tests were not run.
