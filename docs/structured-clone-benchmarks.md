# Structured clone measurements

Baseline commit: `3a7a563`. Release executables were built from it before `structuredClone()`
was added. The after executables use the working tree with the `structured-clone` extension.
Binary hashes and every sample are in [the raw results](benchmarks/structured-clone.json).
`examples/bench/structured_clone.py` generates the fixtures and runs the measurements:

```sh
python3 examples/bench/structured_clone.py --before <dir> --after <dir> --output results.json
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
| Standard CLI with TypeScript |   60,295,264 |  60,342,016 | +0.08% |
| JavaScript-only standard CLI |   57,539,008 |  57,588,528 | +0.09% |

## Startup

| Workload                    | Configuration   | Before ms | After ms | Before RSS MiB | After RSS MiB |
| --------------------------- | --------------- | --------: | -------: | -------------: | ------------: |
| Empty `.js` module          | TypeScript CLI  |      7.60 |     7.36 |           18.2 |          18.2 |
| Empty `.js` module          | JavaScript-only |      7.33 |     7.11 |           18.1 |          18.0 |
| First `structuredClone()`   | JavaScript-only |         - |     7.39 |              - |          18.1 |
| First clone with `transfer` | JavaScript-only |         - |     7.65 |              - |          18.6 |

The wall-time differences for an empty module are within run-to-run noise. Counting retired
instructions over 100 runs of an empty module gave medians of 67.28 million before and 67.89
million after for the JavaScript-only CLI, so the bootstrap module costs about 0.6 million
instructions. A call with options also loads the Web IDL conversions, which adds about
0.25 ms to the first call.

## Throughput

The JavaScript-only CLI is shown. The TypeScript CLI is within 1 ms on every workload.

| Workload                                  | Tuki ms | Tuki RSS MiB | Node ms | Node RSS MiB |
| ----------------------------------------- | ------: | -----------: | ------: | -----------: |
| 100,000 clones of a small claims object   |   109.7 |         48.5 |    78.3 |         51.1 |
| 200 clones of a 1,000-item object graph   |   201.4 |         61.0 |   125.8 |         78.7 |
| 200 clones of a 1M-character string       |    33.1 |        224.9 |    44.0 |         81.0 |
| 50 clones of a 16 MiB `Uint8Array`        |    83.4 |        130.7 |    65.7 |        205.8 |
| 1,000 transfers of a 16 MiB `ArrayBuffer` |     9.9 |         22.9 |    25.4 |         48.5 |

Node starts about 17 ms slower, which is included in its times. After subtracting startup,
Node clones small objects and object graphs about twice as fast. Tuki writes every value to
a byte record and reads it back, as the specification describes, and has no fast path for
ordinary objects.

Transfers take constant time because the data block moves to the new buffer without being
copied. String clones are fast, but each one copies the string into the record and then
into a new string, and the garbage collector runs rarely enough that peak RSS grows to
225 MiB.
