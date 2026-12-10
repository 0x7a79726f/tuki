# CommonJS interop measurements

Baseline commit: `4baae62`. Release executables were built from it before the CommonJS
work. The after executables use the CommonJS working tree. Binary hashes and every sample
are in [the raw results](benchmarks/commonjs.json).

Machine: macOS 27.0.1 arm64. Compiler: rustc 1.99.1 (58cf8f9c3 2026-10-13).
Node: v24.22.1. Measurements used hyperfine 2.0.0 with `-N` (no shell), three to five
warmups, and 30 or 40 runs per configuration. Wall time includes process creation and
runtime startup. Peak RSS includes executable pages and is not a JavaScript heap figure.

Hyperfine also records retired instructions. They vary far less than wall time, so the
tables list both. Node's instruction counts only cover the Volta launcher shim on this
machine and are omitted. Node's wall time and memory are real.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |    8,494,672 |   8,777,712 |  +3.3% |
| JavaScript-only standard CLI |    4,494,016 |   6,021,104 | +34.0% |

The JavaScript-only executable now links the Oxc parser, AST, and visitor crates. Format
detection, top-level await detection, and CommonJS export analysis need a real parser.
It still excludes `oxc_transformer`, `oxc_codegen`, `oxc_semantic`, `oxc_traverse`, and
`tuki-transpiler`. A CLI test checks this. The TypeScript build already linked the parser,
so its growth is the new loader code and the CommonJS built-in.

## Existing workloads

| Workload                | Configuration   | Before ms | After ms | Wall change | Instructions |
| ----------------------- | --------------- | --------: | -------: | ----------: | -----------: |
| Empty module            | TypeScript CLI  |      2.53 |     2.44 |       -3.7% |       +1.45% |
| Empty module            | JavaScript-only |      2.56 |     2.57 |       +0.4% |       +2.65% |
| `console.log` module    | TypeScript CLI  |      2.24 |     2.27 |       +1.6% |       +1.54% |
| `immediate.js`          | TypeScript CLI  |     22.61 |    22.56 |       -0.2% |       -0.07% |
| `immediate-batch.js`    | TypeScript CLI  |     39.28 |    38.95 |       -0.8% |       -0.21% |
| 500-module ESM graph    | TypeScript CLI  |     16.58 |    17.09 |       +3.1% |       +0.54% |
| 500-module ESM graph    | JavaScript-only |     15.90 |    17.00 |       +6.6% |       +0.59% |
| 10,000 `import()` calls | TypeScript CLI  |    116.06 |   119.58 |       +3.0% |       +3.60% |

Startup and scheduling are unchanged within noise. Instruction counts rise by about 1.5%
at startup from registering `node:module` and installing the dynamic import hook. The
JavaScript-only executable's peak RSS grew by about 0.25 MiB at startup and 0.33 MiB on
the ESM graph, which matches its larger executable. Peak RSS for the TypeScript executable
changed by less than 0.12 MiB.

The JavaScript-only ESM graph comparison was noisy. Its after samples have a 1.2 ms standard
deviation, and an earlier run of the same binary averaged 16.18 ms. Instructions rose 0.59%.
Untyped `.js` files now pass a substring check before any parse. `.mjs` files skip format detection.

Repeated `import()` of a cached module is 3.6% slower by instructions, about 0.35 µs per
call. The dynamic import hook now records each call as an evaluation root so `require()`
can tell which modules are still evaluating. This cost has not been optimized.

## New workloads

These had no baseline because the earlier runtime rejected CommonJS. Node is listed for
scale only. It is not a claim about general performance.

| Workload                           | Tuki ms | Instructions | Tuki MiB | Node ms | Node MiB |
| ---------------------------------- | ------: | -----------: | -------: | ------: | -------: |
| `console.log` CommonJS entry       |    2.49 |       32.6 M |     4.80 |       - |        - |
| 500-module CommonJS graph          |   16.22 |      283.1 M |     7.48 |   38.50 |    55.06 |
| 500-module mixed graph             |   29.80 |      515.2 M |     8.51 |   45.88 |    57.73 |
| ESM importing 200 CommonJS modules |   18.61 |      377.7 M |     8.75 |   42.55 |    59.13 |
| CommonJS requiring 200 ES modules  |   21.09 |      368.9 M |     7.44 |   34.82 |    55.44 |
| 100,000 cached `require()` calls   |   32.37 |      930.1 M |     5.02 |   45.51 |    51.69 |

The first CommonJS module costs about 0.2 ms because the CommonJS loader is compiled
on demand. The CommonJS graph costs the same instructions as the equivalent ESM graph.
It uses 1.7 MiB more memory because each module keeps a `Module` object and a wrapper
function.

The mixed graph alternates ESM and CommonJS modules, so half of its modules are ES modules
loaded by `require()`. Each of those creates a probe module and parses the target's static
graph with Oxc to rule out top-level await and cycles before linking. That accounts for the
higher instruction count. Export analysis parses each imported CommonJS module once; the
200-module case adds about 95 M instructions over a plain graph. Cached `require()` costs
about 0.3 µs per call, mostly argument validation and cache lookup in JavaScript.

## Reproducing

The graph generators and commands are not committed. Each graph is a binary tree of 500
modules, because a 500-deep chain exceeds the QuickJS stack in both versions. Mixed graphs
alternate formats by module index. Binaries were invoked directly, for example:

```sh
hyperfine -N --warmup 3 --runs 30 \
  './tuki-baseline esm/main.mjs' \
  './tuki-new esm/main.mjs'
```
