# URL measurements

Measured on macOS 27.0.1 ARM64 with release executables. Node is pinned to 24.22.1;
Bun is 1.4.5 and Deno is 2.9.9. These are local microbenchmarks, not general runtime
performance claims. Linux and Windows were not measured.

The [raw results](benchmarks/url.json) contain binary hashes, versions, all samples,
startup runs and RSS observations. The Tuki baseline is the pre-milestone release
executable from commit `c83c389`. The implementation executable was built from the
implementation commits through `c23b37b`, before the test and report commits.
Binary hashes identify the actual measured executables.

## Reproduce

```sh
cargo build -p tuki-cli --release
python3 examples/bench/url.py \
    --tuki target/release/tuki \
    --before /path/to/pre-url/tuki \
    --node /path/to/node-24.22.1 \
    --bun /path/to/bun \
    --deno /path/to/deno \
    --rounds 7 --output results.json
```

The script runs the executables directly. It discards one full workload run per
runtime and warms each operation for up to 200 iterations. Seven samples rotate
runtime order. Inputs, iteration counts and checksums are identical. Compilation
of URLPattern objects is measured separately from repeated matching of an already
compiled object. The JavaScript engines retain their normal JIT and GC settings.
Process startup is excluded from operation timings. It is measured separately with
21 empty-module launches per runtime.

## API timings

Median nanoseconds per operation. Lower is better. Component writes include a read
back of the changed pathname. Parameter mutation includes parsing, append, set,
value-specific deletion, sorting and serialization. Parameter iteration traverses a
live list; pattern execution materializes component dictionaries and captures.

| Operation       |   Tuki |  Node |   Bun |    Deno |
| --------------- | -----: | ----: | ----: | ------: |
| construct       |  1,442 |   337 |   142 |     455 |
| construct-base  |  1,782 |   513 |   121 |     672 |
| get-component   |    118 |    15 |    13 |      14 |
| set-component   |  1,085 |   345 |   191 |     576 |
| get-all         |  1,316 |   129 |   160 |     204 |
| serialize       |     60 |     4 |     7 |       9 |
| params-parse    |  1,170 |   384 |   246 |     643 |
| params-mutate   |  3,493 |   747 |   526 |   1,665 |
| params-iterate  |    673 |    80 |    95 |     194 |
| idna-ascii      |    627 |   399 |   418 |     396 |
| idna-unicode    |    667 |   451 |   349 |     394 |
| pattern-compile | 11,805 | 2,162 | 2,030 | 187,153 |
| pattern-test    |  1,631 |   303 |   221 |     178 |
| pattern-exec    |  5,094 | 3,471 |   932 |     368 |

Tuki is slower than the comparison runtimes on these API workloads. The measurements
include Web IDL wrappers, value conversion, native dispatch and LibJS execution;
they do not isolate the parsing library. Deno's high pattern-compilation cost in
this fixture does not imply the same difference for other pattern shapes.

## Startup and executable size

The baseline and implementation use the standard CLI with TypeScript enabled. All
empty modules are JavaScript. Sizes are unstripped executable bytes. Executables
have different feature sets, so their sizes are not a comparison of equivalent
runtime functionality.

| Executable  |       Bytes | Empty-module startup, median ms |
| ----------- | ----------: | ------------------------------: |
| tuki-before |  61,153,792 |                            8.16 |
| tuki        |  63,795,616 |                            8.77 |
| node        | 122,545,856 |                           21.08 |
| bun         |  88,661,024 |                            6.94 |
| deno        |  84,147,312 |                            8.54 |

The complete milestone adds 2,641,824 executable bytes (4.32%).
This includes Ada, pattern support, globals, Node compatibility and shared file URL
conversion. It does not measure the marginal size of an Ada URLPattern bridge.

## Component snapshot tradeoff

An isolated three-sample probe compared native crossings for every getter with a
lazy cache of Ada's serialized URL and offsets. All-component reads improved from
3,849 to 1,289 ns/op and serialization from 335 to 58 ns/op. Construction changed
from 1,305 to 1,417 ns/op, while setting and reading a component changed from 865 to
1,067 ns/op. The cache is retained because it avoids repeated native crossings for
read-heavy use; mutation invalidates it. These are separate probe samples, not
values substituted into the seven-sample table. Both
[before](benchmarks/url-snapshot-before.json) and
[after](benchmarks/url-snapshot-after.json) samples are retained.

## Native parser comparison

The standalone Cargo evaluator compares the pinned Ada bindings with the Rust
`url` parser already used by Tuki's module loader. Both parse the same four URLs;
relative-resolution operations include parsing the same base. Outputs have equal
serialized-length checksums. Seven rounds alternate backend order. Medians below
include native parsing and serialization access, with no JavaScript wrapper.

```sh
cargo build --release --manifest-path examples/bench/url-evaluation/Cargo.toml \
    --target-dir target
target/release/tuki-url-evaluation
```

| Operation | Ada, ns/op | Rust url, ns/op |
| --------- | ---------: | --------------: |
| construct |        170 |             213 |
| base      |        347 |             366 |

[Every sample](benchmarks/url-native.csv) is retained. Ada's native parse advantage
on these inputs does not remove the JavaScript-level gap in the first table.
Ada's C++ URLPattern was evaluated at its provider/API and build boundaries, but no
LibRegex bridge was built or timed. No speed or size claim is made against that
alternative. See [the backend decision](url.md#backend-choices).

## Memory and collection

The API script follows its timings with six batches of 10,000 URL allocations,
live parameter mutation and serialization. It drops each batch's objects and
records process RSS. It does not force GC or adjust engine heap sizes. RSS includes
executable pages, native allocations and allocator caching; it is not a JavaScript
heap measurement. The table shows the median RSS for the first and sixth batch
over all seven processes.

| Runtime | First batch, MiB | Sixth batch, MiB |
| ------- | ---------------: | ---------------: |
| tuki    |            123.4 |            146.9 |
| node    |            115.4 |            116.4 |
| bun     |             57.1 |             66.6 |
| deno    |             44.1 |             48.8 |

Tuki's RSS grows during this allocation workload. These observations do not establish
a leak or prove a steady-state bound. The separate embedding probe constructs
100,000 URLs, parameter lists and patterns over ten rounds, with explicit collections
between rounds. Each round finishes LibGC's incremental sweep by starting another
collection. Run it with `target/release/collection`. Its
[per-round RSS samples](benchmarks/url-collection.csv) include the embedded runtime,
compiled module records and allocator retention, and are not directly comparable to
the standard CLI table.

Rust lifetime tests count native URL and pattern state destructors after GC and
runtime teardown. They verify zero remaining native states after collection and
zero after dropping a runtime with live JavaScript wrappers. RSS may remain above
its initial value even when those resources have been destroyed.
