# Native URL evaluation

This standalone Cargo project compares Ada with Rust's `url` parser and provides an
embedding allocation/collection probe. It does not change Tuki's runtime dependencies.

```sh
cargo build --release --manifest-path examples/bench/url-evaluation/Cargo.toml \
    --target-dir target
target/release/tuki-url-evaluation
target/release/collection
```

The native comparison alternates backend order for seven rounds, includes base URL
parsing on both sides, and prints timing and checksum CSV records. Inputs are valid
scalar strings, as the Web API supplies after Web IDL conversion. Panics indicate
invalid fixed fixtures, not a production error policy.

The collection probe installs only the Web URL extension, then constructs and drops
10,000 URL and pattern objects in each of ten rounds. It explicitly collects between
rounds and prints current RSS through `ps` on Unix. It does not expose a production
`gc()` global. Native destructor counts are checked by `cargo test -p tuki-url`.
See [the measurements](../../../apps/website/content/docs/benchmarks/url.mdx).
