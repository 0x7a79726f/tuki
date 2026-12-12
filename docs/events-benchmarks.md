# Events measurements

Baseline commit: `f7e9885`. Release executables were built from it before the `events`
extension was added. The after executables use the working tree with the extension and the
referenced-timer accounting in the event loop. Binary hashes and every sample are in
[the raw results](benchmarks/events.json). `examples/bench/events.py` generates the
fixtures and runs the measurements:

```sh
python3 examples/bench/events.py --before <dir> --after <dir> --output results.json
```

Each directory holds `tuki-typescript` (default features) and `tuki-javascript`
(`--no-default-features`). Both were built with `cargo build --release`.

Machine: macOS 27.0.1 arm64. Compiler: rustc 1.98.0 (88d9e12ae 2026-08-18). Node: v24.22.1.
Each configuration had 3 warmups, 20 timed runs in rotating order, and 5 peak RSS runs. The
tables show medians. Wall time includes process creation and startup. Peak RSS includes
executable pages and is not a JavaScript heap figure.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |   60,341,520 |  60,414,208 | +0.12% |
| JavaScript-only standard CLI |   57,585,680 |  57,659,536 | +0.13% |

## Startup

| Workload           | Configuration   | Before ms | After ms | Before RSS MiB | After RSS MiB |
| ------------------ | --------------- | --------: | -------: | -------------: | ------------: |
| Empty `.js` module | TypeScript CLI  |      7.22 |     7.23 |           18.2 |          18.5 |
| Empty `.js` module | JavaScript-only |      7.14 |     7.26 |           18.0 |          18.4 |
| First dispatch     | TypeScript CLI  |         - |     7.84 |              - |          19.2 |
| First dispatch     | JavaScript-only |         - |     7.71 |              - |          19.2 |

The wall-time differences for an empty module are within run-to-run noise. Counting retired
instructions over 40 runs of an empty module gave medians of 67.8 million before and 70.8
million after for the JavaScript-only CLI.

Bootstrap must define the five interface objects as globals, so their module is always
evaluated. A first version kept the algorithms in the same module and cost 5.7 million
instructions at startup. The algorithms and argument conversions now live in
`tuki:events/algorithms`, which loads on the first constructor or method call. That reduced
the startup cost to 3.0 million instructions. A script that constructs a target, adds a
listener, and dispatches one event retires 77.6 million instructions, so the first use pays
about 6.8 million for compiling the algorithms and the Web IDL conversions.

## Throughput

The JavaScript-only CLI is shown. The TypeScript CLI is within 3 ms on every workload.

| Workload                                          | Tuki ms | Tuki RSS MiB | Node ms | Node RSS MiB |
| ------------------------------------------------- | ------: | -----------: | ------: | -----------: |
| 100,000 dispatches to 3 listeners                 |   123.3 |         79.6 |    30.1 |         53.1 |
| 100 rounds of adding and removing 1,000 listeners |   296.2 |         65.2 |   108.4 |         54.6 |
| 100,000 controllers aborted with a listener       |   276.6 |         65.3 |   185.8 |         61.9 |
| 100,000 `AbortSignal.any()` signals aborted       |   658.7 |        100.8 |   417.5 |        403.8 |
| 10,000 `AbortSignal.timeout(1)` signals           |    43.3 |         47.3 |    54.1 |         86.2 |

Node starts about 16 ms slower, which is included in its times. After subtracting startup,
Node dispatches events about 16 times as fast. Its JIT compiler inlines the small functions
that each dispatch calls, while LibJS calls them. Each Tuki event construction also calls a
native operation for `Event.timeStamp`.

In the `AbortSignal.any()` workload, a long-lived signal is combined with a new signal on
every iteration. Tuki holds dependent signals weakly in their sources and prunes collected
ones, so peak RSS stays near 100 MiB. Node reaches 404 MiB on the same workload.

## Timer dispatch

Timeout signals use unreferenced timers. The event loop now counts unreferenced tasks
separately, so these workloads check that ordinary timers did not slow down.

| Workload                              | Configuration   | Before ms | After ms |
| ------------------------------------- | --------------- | --------: | -------: |
| Chain of 200,000 `setImmediate` calls | TypeScript CLI  |     91.01 |    89.42 |
| Chain of 200,000 `setImmediate` calls | JavaScript-only |     90.31 |    89.50 |
| 20,000 concurrent 1 ms timeouts       | TypeScript CLI  |     21.37 |    21.45 |
| 20,000 concurrent 1 ms timeouts       | JavaScript-only |     21.14 |    21.52 |

The differences are within run-to-run noise.
