# Extension architecture benchmarks

December 10, 2026. macOS arm64, Rust 1.99.1. Baseline executables were preserved
from `612f237` before extraction. All builds use the default Cargo release profile.
The CLI comparisons contain equivalent JavaScript APIs. The TS configurations
enable runtime TypeScript. The JS configurations disable runtime TypeScript.

## Results

Times include process startup. RSS is the median of maximum resident-set measurements.
Throughput divides 100,000 callbacks by median process time and also includes startup.

| Measurement                             | Before TS | After TS |   Before JS |    After JS |  Minimal JS |
| --------------------------------------- | --------: | -------: | ----------: | ----------: | ----------: |
| Binary, MiB                             |     7.226 |    7.147 |       3.408 |       3.307 |       2.226 |
| JavaScript startup, ms                  |     2.889 |    2.890 |       2.874 |       2.853 |       2.312 |
| JavaScript startup, MiB max RSS         |     4.281 |    4.172 |       4.156 |       4.031 |       3.297 |
| TypeScript startup, ms                  |     2.884 |    2.910 | Unavailable | Unavailable | Unavailable |
| TypeScript startup, MiB max RSS         |     5.516 |    5.422 | Unavailable | Unavailable | Unavailable |
| Chained immediates, ms                  |    26.781 |   22.057 |      26.845 |      21.994 | Unavailable |
| Chained immediates, MiB max RSS         |     4.281 |    4.156 |       4.156 |       4.047 | Unavailable |
| Chained immediates, million callbacks/s |     3.734 |    4.534 |       3.725 |       4.547 | Unavailable |
| Queued immediates, ms                   |    42.446 |   37.537 |      42.106 |      37.364 | Unavailable |
| Queued immediates, MiB max RSS          |    41.484 |   41.359 |      41.375 |      41.266 | Unavailable |
| Queued immediates, million callbacks/s  |     2.356 |    2.664 |       2.375 |       2.676 | Unavailable |

The default executable is 82,896 bytes smaller (1.09%). The JavaScript-only CLI is
105,728 bytes smaller (2.96%). JavaScript and TypeScript startup changed by less than
1% in these runs. The default chained-callback time decreased about 17.6%, and
queued-callback time decreased about 11.6%. Those observations apply to these
workloads and configurations, not to general application performance.

The minimal example excludes API extensions and runtime TypeScript. It has no timer
APIs, so callback throughput is unavailable. It uses a small argument-handling
harness instead of the CLI parser. Its startup figures describe an embedding
configuration, not extension registration cost alone.

## Dependency and regression investigation

The scheduler source and algorithms are unchanged. Registry and extension-state
lookups happen during loading or explicit state access, not on standard timer
dispatch. Native bindings use ordinary core adapter functions.

An intermediate build showed a roughly 5% JavaScript-only chained-callback slowdown.
Inline hints on the two timer adapters did not consistently improve both builds,
so they were removed. [Adapter experiment samples](benchmarks/extensions-adapters.json)
record that isolated comparison.

The dependency review then found that core still enabled Tokio full features,
including an unused I/O reactor. Core now enables only task, sync, and time support.
The filesystem extension enables filesystem support. The CLI continues using a
current-thread Tokio runtime with the same blocking-pool defaults. No scheduler
batch sizes, thread counts, optimization profiles, or benchmark workload sizes changed.

An isolated build of the same refactor with `--features tokio/full` reproduced the
slower callback results. [Tokio feature experiment samples](benchmarks/extensions-tokio-features.json)
compare that build against the narrower dependency configuration. The final build
no longer shows the intermediate regression. Embedders that enable more Tokio
features can produce different results. These experiments were collected before
the final bootstrap-cache fix. The table above uses the final implementation.

## Method

The [benchmark script](../examples/bench/module_loading.py) executes binaries directly.
It performs a capability probe and five warmups per supported workload, 30 timed
runs with rotating variant order, and five separate RSS runs. Startup inputs are
`void 0;` and a typed constant. Callback workloads are the unchanged immediate
benchmark files. `/usr/bin/time -l` reports RSS in bytes.

[Final raw samples and executable hashes](benchmarks/extensions.json) are included.
The package boundaries and required Tokio features changed during this refactor.
The source workload, public standard APIs, CLI execution policy, and compiler
release profile remain equivalent in the before/after comparisons.

```sh
cargo build -p tuki-cli --release
cp target/release/tuki /tmp/tuki-after
cargo build -p tuki-cli --release --no-default-features
cp target/release/tuki /tmp/tuki-after-js
cargo build -p tuki-core --example minimal --release --no-default-features

python3 examples/bench/module_loading.py \
  --baseline /path/to/preserved-before \
  --baseline-javascript-only /path/to/preserved-before-js \
  --typescript /tmp/tuki-after \
  --javascript-only /tmp/tuki-after-js \
  --minimal target/release/examples/minimal \
  --output /tmp/extensions.json
```

## Validation boundaries

- Workspace tests passed in debug and release, with and without runtime TypeScript.
- The existing Node differential tests passed in all four configurations.
- Minimal, encoding-only, and timer-only runtime feature selections passed their tests.
- JavaScript-only binaries contain no Oxc parser/transformer symbols or normal dependencies.
- Core has no extension/runtime normal dependency. Timer-only builds exclude API encoding,
  Buffer, console, and filesystem crates. Source-map VLQ decoding retains its own Base64 library.
- Builds without Node.js, npm, pnpm, or tsc on PATH succeeded.

Measurements do not cover large module graphs, long-lived state, rejection-heavy
workloads, or many retained source maps. No Linux or Windows execution or performance
results were collected.
