# Performance

## Performance

Startup latency and memory consumption are important project characteristics.

Avoid eagerly initializing APIs that may never be used. Avoid unnecessary allocations, cloning, locking, and dynamic dispatch.

Pay particular attention to:

- Context entry overhead.
- JavaScript callback allocations.
- Persistent value retention.
- Native-to-JavaScript conversions.
- Event loop dispatch overhead.
- Cross-thread communication.
- Garbage collection pressure.
- Runtime initialization.
- Unnecessary copies of binary data.

Do not optimize based solely on assumptions. Measure the existing implementation, make an isolated change, and measure again.

Do not sacrifice correctness or API compatibility for benchmark results.

Compare optimized release binaries directly. Do not benchmark through `cargo run`.

Example:

```bash
cargo build -p tuki-cli --release

hyperfine --warmup 5 \
  'node examples/bench/immediate-batch.js' \
  './target/release/tuki examples/bench/immediate-batch.js'
```

Do not claim general superiority over another runtime based on a narrow microbenchmark.
