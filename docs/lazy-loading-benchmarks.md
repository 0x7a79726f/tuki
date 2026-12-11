# Lazy built-in loading measurements

Baseline commit: `ef0cbf6`, the cryptography milestone. Its release executables were built
from a `git archive` export. The after executables use the lazy loading working tree. Every
sample is in [the raw results](benchmarks/lazy-loading.json). `examples/bench/lazy_loading.py`
generates the fixtures and runs hyperfine:

```sh
python3 examples/bench/lazy_loading.py --before <dir> --after <dir> --output results.json
```

Each directory holds `tuki-typescript` (default features) and `tuki-javascript`
(`--no-default-features`), built with `cargo build --release -p tuki-cli`.

Machine: macOS 27.0.1 arm64. Compiler: rustc 1.99.1. hyperfine 2.0.0. Startup and first-use
workloads ran 200 times and the others 20 times, each after 3 warmups. Tables show medians
for the JavaScript-only executables. The TypeScript executables differ by less than 0.3
million instructions in every row. Instructions are retired user and kernel instructions
for the whole process, including process creation. Peak RSS includes executable pages.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |    9,629,648 |   9,671,520 |  +0.4% |
| JavaScript-only standard CLI |    6,887,184 |   6,932,720 |  +0.7% |

The growth comes from the lazy loader, the panic hook, and the commit metadata.

## Startup and first use

| Workload                         | Before instr. | After instr. | Before ms | After ms | Before MiB | After MiB |
| -------------------------------- | ------------: | -----------: | --------: | -------: | ---------: | --------: |
| Empty `.js` module               |        38.81M |       33.87M |      3.18 |     2.72 |       5.33 |      5.16 |
| Typed `.ts` module (TypeScript)  |        39.61M |       34.59M |      3.14 |     2.79 |       6.73 |      6.44 |
| `crypto.randomUUID()`            |        38.53M |       33.59M |      3.04 |     2.67 |       5.36 |      5.19 |
| First `crypto.getRandomValues()` |        40.09M |       36.00M |      3.16 |     2.88 |       5.70 |      5.52 |
| First `crypto.subtle.digest()`   |        40.29M |       40.30M |      3.18 |     3.21 |       5.84 |      5.88 |
| `import 'node:crypto'` and hash  |        53.08M |       48.21M |      4.12 |     3.76 |       5.89 |      5.86 |

Startup no longer compiles the Web Crypto algorithms and Web IDL conversions. That saves
about 4.9 million instructions, 0.46 ms, and 0.17 MiB for every program. The panic hook and
commit metadata add no measurable startup cost.

The cold costs follow from the table. The first `getRandomValues()` loads `random` and
`webidl` for about 2.1 million instructions over an empty module. The first `SubtleCrypto`
call also loads `algorithms`, for about 6.4 million. That matches what the baseline paid at
startup, so a program that uses `SubtleCrypto` ends up where it was.

An earlier version parsed every built-in in the target graph with Oxc to find imports and
top-level await. That cost about 1.5 million instructions and 0.65 MiB on the first
`SubtleCrypto` call. The loader now follows imports recorded by the resolver and parses a
source only when it contains `await`, which no crypto module does.

## Repeated work

| Workload                                        | Before instr. | After instr. | Before ms | After ms |
| ----------------------------------------------- | ------------: | -----------: | --------: | -------: |
| 200,000 `getRandomValues()` of 16 bytes         |        24.34G |       24.22G |    1078.2 |   1088.9 |
| 20,000 awaited `subtle.digest()`                |        5.191G |       5.194G |     225.6 |    227.4 |
| 100,000 `require()` of ESM after cache deletion |        36.49G |       36.13G |    1970.3 |   1954.7 |
| 100,000 sequential `setImmediate()`             |        494.1M |       489.8M |      23.4 |     23.2 |
| Batched `setImmediate()`                        |        766.3M |       782.3M |      39.6 |     40.6 |
| 100,000-step promise chain                      |        991.6M |      1045.8M |      44.5 |     47.7 |

Repeated crypto operations and repeated `require()` of ES modules are unchanged within
noise. Each getter call after the first costs about 750 instructions. That is a native call,
a hash lookup, and a handle restore, with no allocation. Web Crypto keeps the namespace in a
module variable after the first load, so its hot paths skip the getter. A separate run of
200,000 zero-length `getRandomValues()` calls measured 118,070 instructions per call before,
118,755 when the getter ran on every call, and 117,993 with the cached namespace.

The promise chain difference comes from QuickJS garbage collection timing, not from work
per job. The scheduler and promise job paths did not change. Varying the chain length flips
the sign of the difference:

| Chain length | Before instr. | After instr. | Change |
| -----------: | ------------: | -----------: | -----: |
|       50,000 |        544.8M |       514.5M |  -5.6% |
|       90,000 |        914.1M |       966.0M |  +5.7% |
|      170,000 |       1785.7M |      1699.9M |  -4.8% |
|      220,000 |       2149.3M |      2267.5M |  +5.5% |

The smaller startup heap moves the points where collections run while the chain grows. The
batched `setImmediate()` workload also peaks at 42 MiB and likely has the same cause, but it
was not checked separately.

Every `getRandomValues()` call costs about 118,000 instructions even for an empty array,
before and after this change. That cost is outside the lazy loading path and was not
investigated here.

## Limitations

These are single-machine measurements on macOS arm64. Wall times below 5 ms include process
creation and vary by about 0.1 ms between runs. Instruction counts are more stable. The
results do not show how lazy loading behaves for other extensions. Those were not migrated
because their built-ins are small: the largest eagerly loaded one, `encoding`, is 5.3 KB.
