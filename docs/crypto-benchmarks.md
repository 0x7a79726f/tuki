# Cryptography milestone measurements

Baseline commit: `d7a479e`. Release executables were built from it before this milestone.
The after executables use the milestone working tree. Binary hashes and every sample are in
[the raw results](benchmarks/crypto.json). `examples/bench/crypto.py` generates the fixtures
and runs the measurements:

```sh
python3 examples/bench/crypto.py --before <dir> --after <dir> --output results.json
```

Each directory holds `tuki-typescript` (default features) and `tuki-javascript`
(`--no-default-features`). Both were built with `cargo build --release`.

Machine: macOS 27.0.1 arm64. Compiler: rustc 1.99.1 (58cf8f9c3 2026-10-13). Node: v24.22.1.
Each configuration had 3 warmups, 20 timed runs in rotating order, and 5 peak RSS runs. The
tables show medians. Wall time includes process creation and startup. Peak RSS includes
executable pages and is not a JavaScript heap figure.

## Binary size

| Configuration                | Before bytes | After bytes | Change |
| ---------------------------- | -----------: | ----------: | -----: |
| Standard CLI with TypeScript |    8,947,520 |   9,629,648 |  +7.6% |
| JavaScript-only standard CLI |    6,188,416 |   6,870,672 | +11.0% |

In the JavaScript-only executable, `__text` grew by 269 KB and constant data by 92 KB. The
rest is segment page alignment. The growth comes from the five digest implementations
instantiated for hashing, HMAC, and PBKDF2, scrypt, the native operation bindings, and the
embedded built-in sources.

## Startup

| Workload             | Configuration   | Before ms | After ms | Before RSS MiB | After RSS MiB |
| -------------------- | --------------- | --------: | -------: | -------------: | ------------: |
| Empty `.js` module   | TypeScript CLI  |      4.07 |     4.49 |           4.86 |          5.33 |
| Empty `.js` module   | JavaScript-only |      4.01 |     4.36 |           4.81 |          5.34 |
| Typed `.ts` module   | TypeScript CLI  |      4.20 |     4.60 |           6.08 |          6.53 |
| First `crypto` use   | TypeScript CLI  |         - |     4.84 |              - |          5.70 |
| `node:crypto` import | TypeScript CLI  |         - |     5.79 |              - |          5.84 |

Startup grew by about 0.4 ms and 0.45 MiB. A separate hyperfine run with 1,500 samples
per binary counted 31.3 million instructions for an empty module before this milestone and
39.3 million after. A build whose crypto bootstrap evaluated nothing counted 31.5 million,
so about 7.8 million instructions come from compiling and evaluating the Web Crypto modules.
Moving the algorithm code to a lazily loaded module reduced that to 2.7 million, but core
cannot load a private module synchronously, so that version was not kept. See
[cryptography](crypto.md#architecture).

## Throughput

| Workload                                   | Tuki ms | Tuki RSS MiB | Node ms | Node RSS MiB |
| ------------------------------------------ | ------: | -----------: | ------: | -----------: |
| 100,000 `randomBytes(32)`                  |    59.0 |          5.9 |    82.3 |         56.0 |
| 2,000 `getRandomValues()` of 64 KiB        |    41.3 |          5.9 |    38.6 |         49.6 |
| 100,000 SHA-256 hashes of 11 bytes         |   230.1 |          5.9 |    57.9 |         57.2 |
| SHA-256 of 64 MiB                          |    30.1 |         69.9 |    53.0 |        112.9 |
| 100,000 SHA-512 updates of 1 KiB           |    97.9 |          5.9 |    83.2 |         52.1 |
| 100,000 HMAC-SHA-256 of 11 bytes           |   281.2 |          5.9 |   113.0 |         56.5 |
| 20,000 awaited `subtle.digest()`           |   228.4 |          5.9 |   174.6 |         54.8 |
| 256 concurrent `subtle.digest()` of 1 MiB  |    54.0 |        264.8 |    68.3 |        306.6 |
| 20,000 awaited HMAC `subtle.sign()`        |   202.7 |          6.0 |   196.7 |         55.6 |
| 8 PBKDF2 (100,000 iterations) and 8 scrypt |    68.3 |         70.3 |   100.1 |         96.3 |

These rows use the TypeScript CLI. The JavaScript-only executable is within 1% on every
workload. Wall times include each runtime's startup, which is about 4.5 ms for Tuki and
25 ms for Node.

Bulk hashing and key derivation are faster than Node here. Small one-shot hashes and HMACs
are about four times slower. Each `createHash()` call constructs a JavaScript object with
private fields, a native class instance, and a `Buffer` or string for the result. Node
spends less per call. The concurrent digest workload copies each 1 MiB input before hashing
it on the blocking pool, so peak memory holds all 256 copies.
