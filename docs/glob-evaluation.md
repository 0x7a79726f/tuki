# Glob matcher evaluation

No evaluated crate implements Node 24.22.1's minimatch behavior closely enough to replace
the matcher directly. Tuki now uses a native Rust port of that bundled minimatch release,
shared by `path.matchesGlob()` and the filesystem glob APIs. It uses Ladybird's existing
pure Rust LibRegex crates and adds no new third-party algorithm dependency to the runtime.

The replacement fixes behavior, including extglobs, brace ranges, Unicode POSIX classes
and Windows path normalization. It costs more than the previous native subset. The
measurements below include that regression.

## Compatibility reference

The reference is Node.js 24.22.1's
[path glob tests](https://github.com/nodejs/node/blob/v24.22.1/test/parallel/test-path-glob.js),
[filesystem traversal](https://github.com/nodejs/node/blob/v24.22.1/lib/internal/fs/glob.js)
and bundled minimatch 10.2.6. A generator combines minimatch's upstream test patterns with
those Node cases and explicit ranges, extglobs, dotfiles, drive/UNC paths, Unicode,
case handling, lone surrogates and globstar cases.

The full corpus contains 398 patterns crossed with 180 paths: 71,640 pairs. Each pair
has four expected results: POSIX and Windows, each with and without case folding. The
reference agrees with Node's public API on the host-selected variants. Tuki agrees on
all 143,280 public API comparisons on macOS. Rust candidates receive 70,488 well-formed
UTF-8 pairs, since their string APIs cannot represent lone surrogates.

| Candidate            | Version   | Disagreements / comparisons | Decision                                                                                                                 |
| -------------------- | --------- | --------------------------: | ------------------------------------------------------------------------------------------------------------------------ |
| Previous native Tuki | `c01df73` |             6,249 / 140,976 | Missing extglobs, ranges and Unicode class behavior. Host-selected case policy only.                                     |
| fast-glob            | 1.1.2     |            20,990 / 281,952 | Small pure Rust implementation, but different extglob, range, dotfile and Unicode behavior.                              |
| globset              | 0.4.22    |            13,595 / 281,952 | Compiled matching is fast. Extglobs and ranges do not have minimatch semantics; dotfile and normalization rules differ.  |
| satch                | 0.1.0     |            16,870 / 281,952 | Basic segment matcher. Extglobs, ranges and Unicode classes remain incompatible.                                         |
| zlob                 | 1.8.3     |            14,758 / 281,952 | Supports extglobs, but path boundaries, ranges and other cases differ. It wraps Zig through FFI, so it is not pure Rust. |
| glob-match           | 0.2.1     |            21,278 / 281,952 | Similar compatibility gaps to fast-glob.                                                                                 |
| glob                 | 0.3.4     |            16,752 / 281,952 | Useful filesystem syntax, but missing minimatch extensions and normalization.                                            |
| wax                  | 0.7.0     |            20,581 / 281,952 | A different pattern language; rejects the tested minimatch extglob syntax.                                               |

These are observations of the adapters, not compliance percentages. Cross-product corpora
contain many easy nonmatches, so a high agreement rate can hide missing features. The
adapters normalize separators and enable exposed flags; they do not emulate missing syntax
or case policies. Some candidates have no equivalent case-folding option. `zlob` uses
BRACE, DOUBLESTAR_RECURSIVE, EXTGLOB and NOESCAPE, without PERIOD, which would enable
wildcard matching of dotfiles. Parse failures count as nonmatches. The evaluator contains
candidate panics; Tuki does not use those candidates or such a fallback.

[Raw category counts and example disagreements](benchmarks/glob-crates-compatibility.txt)
and the [isolated evaluator](../examples/bench/glob-evaluation/README.md) preserve the
configuration and reproduction commands. Runtime tests retain the upstream path cases
and targeted regressions. Filesystem tests compare sync, callback and async iteration,
argument validation, module identities, exclusions, Dirents and symlink cycles with Node.
Separate Tuki tests exercise mutated intrinsics.

## Public API measurements

Measured on macOS arm64 with release binaries, Node 24.22.1 and Bun 1.4.4. Each row is the
median of seven fresh-process samples in rotating runtime order. Every process prepares
paths and patterns, warms 200 calls, then times 10,000 glob calls or 5,000 CPU calls with
`process.hrtime.bigint()`. Startup, module loading and fixture generation are excluded.
Unique timed patterns are distinct from the warmup patterns.

The historical JavaScript implementation comes from `110d0db^`. The benchmark loads its
matching code in the current Tuki release with equivalent captured public intrinsics.
The previous native release was preserved from `235afc8` before the glob replacement.
Exact binary SHA-256 values, samples and ranges are in
[the raw results](benchmarks/node-api-audit.json).

| Workload    | Patterns | Previous JS | Previous native |  Tuki |   Node |   Bun |
| ----------- | -------- | ----------: | --------------: | ----: | -----: | ----: |
| One segment | Repeated |       1.522 |           0.354 | 0.474 |  0.335 | 0.072 |
| One segment | Unique   |       1.545 |           0.545 | 2.244 |  4.193 | 0.090 |
| Globstar    | Repeated |       2.558 |           0.351 | 0.518 |  0.450 | 0.069 |
| Globstar    | Unique   |       2.825 |           0.492 | 1.843 |  3.467 | 0.091 |
| Non-ASCII   | Repeated |       2.379 |           0.403 | 0.541 |  0.425 | 0.079 |
| Non-ASCII   | Unique   |       2.532 |           0.539 | 1.878 |  3.499 | 0.136 |
| Extglob     | Repeated |           - |               - | 0.509 |  0.419 | 0.072 |
| Extglob     | Unique   |           - |               - | 4.817 | 10.330 | 0.112 |

Times are microseconds per call. Each path matches its pattern. The previous JavaScript
and native matchers return false for the extglob workload, so their timings for it are
omitted. Bun is a timing comparison on these fixtures, not the compatibility reference.

| CPU access  |  Tuki |  Node |   Bun |
| ----------- | ----: | ----: | ----: |
| Length only | 5.936 | 4.915 | 0.610 |
| All fields  | 6.344 | 5.624 | 7.253 |

The full CPU workload reads each model, speed and all five time counters. Length-only
access in Tuki enumerates CPUs eagerly, preserving Node's ordinary array descriptors as
requested after reviewing the laziness trade-off. Bun's length-only result reflects its
own deferred behavior. Tuki caches only the stable macOS model and nominal frequency;
every call still reads fresh CPU times.

Run the public benchmark with preserved release executables:

```sh
python3 examples/bench/node_api_audit.py \
  --before /path/to/previous/tuki \
  --after ./target/release/tuki \
  --output results.json
```

## Candidate crate timings

The separate Rust evaluator measures library calls, without a JavaScript/native boundary.
It prepares fixtures outside timing, warms 100 calls and rotates candidates for seven
rounds of 2,000 calls. Repeated cases reuse compiled patterns where exposed; unique cases
include compilation. The previous native matcher retains its one-entry cache. These
numbers are not directly comparable with the public API table.

| Matcher         |    One segment |       Globstar |      Non-ASCII |       Extglob |
| --------------- | -------------: | -------------: | -------------: | ------------: |
| previous-native |  0.591 / 0.425 |  0.205 / 0.354 |  0.156 / 0.326 |             - |
| fast-glob       |  0.052 / 0.029 |  0.032 / 0.038 |  0.036 / 0.043 |             - |
| globset         |  0.051 / 8.781 | 0.018 / 10.084 | 0.022 / 11.658 |             - |
| glob-match      |  0.077 / 0.036 |  0.048 / 0.057 |  0.050 / 0.063 |             - |
| satch           |  0.593 / 0.206 |  0.329 / 0.333 |  0.288 / 0.304 |             - |
| zlob            |  0.047 / 0.153 |  0.026 / 0.196 |  0.026 / 0.215 | 0.068 / 0.272 |
| glob            |  0.043 / 0.206 |  0.022 / 0.199 |  0.019 / 0.208 |             - |
| wax             | 0.032 / 25.237 | 0.012 / 25.105 | 0.015 / 26.127 |             - |

Times are microseconds per call. Each cell is repeated / unique. A dash means the compiler
rejects the extglob or the matcher returns the wrong answer. All reported matches have
2,000 hits. Raw samples, including the incorrect answers, are in
[the crate timing results](benchmarks/glob-crates-timing.json). fast-glob and glob-match
interpret patterns directly; globset and wax pay substantially more when compiling unique
patterns. Their speed does not resolve the compatibility gaps.

The native port keeps a bounded per-runtime FIFO cache for lexical matching and compiled
handles for filesystem traversal. Large patterns bypass the lexical cache. Regex storage
is boxed so simple segments do not each reserve the space of a full compiled regex.
Expansion deduplication uses a hash set instead of quadratic scans. See
[glob limits](glob.md#implementation-and-limits).

## Validation boundary

Formatting, TypeScript checking, workspace checking, Rust tests, strict Clippy, runtime
conformance, runner self-tests, Node differential tests, npm smoke tests and the selected
WPT suite were run on macOS arm64. Default and JavaScript-only builds were checked, and
the release runtime suite was run. Existing pinned LibJS expected failures remain.
Linux and Windows native execution were not run in this audit. Windows lexical path
matching was exercised on macOS; that does not verify Windows filesystem or OS queries.
