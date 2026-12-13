# Glob matcher comparison

This isolated Cargo project evaluates candidate crates without adding them to Tuki's
workspace or runtime dependencies. `previous_native.rs` preserves the native matcher
from `c01df73`, with its operation binding removed so the evaluator can call it directly.

Use Node.js 24.22.1 to generate the corpus. The generator verifies the downloaded
reference sources by SHA-256 and checks their results against the installed Node:

```sh
scratch=$(mktemp -d)
node examples/bench/glob-evaluation/generate.mjs "$scratch"
cargo build --release --manifest-path examples/bench/glob-evaluation/Cargo.toml
examples/bench/glob-evaluation/target/release/globeval "$scratch/corpus-utf8.json"
./target/release/tuki examples/bench/glob-evaluation/check.mjs "$scratch/corpus.json"
examples/bench/glob-evaluation/target/release/globeval --bench
```

Remove the temporary directory when finished. Rust candidates receive only well-formed
UTF-8 cases because their public interfaces cannot represent lone UTF-16 surrogates.
The Tuki checker receives the full corpus. The candidate adapters enable matching
options where available and normalize Windows separators. They do not emulate missing
syntax or case behavior. Parse failures count as nonmatches. A candidate panic is
contained by the evaluator; it does not become a runtime fallback in Tuki.

The timing mode rotates candidate order for seven rounds. Repeated-pattern cases reuse
compiled matchers where the crate exposes them. Unique cases compile each pattern inside
the timed region. Pattern strings and paths are prepared beforehand. Every result includes
a hit count; a fast incorrect answer is not a compatible implementation.

See [the evaluation and measurements](../../../apps/website/content/docs/benchmarks/glob.mdx).
