# Comprehensive compatibility measurement

These tools extend `tests/runner`. Curated runtime, differential, npm, and WPT
regression suites remain independent and strict.

## Acquire pinned sources

```sh
node tests/compatibility/acquire.mjs node wpt
```

Git caches pinned sources in `artifacts/compatibility/sources`, outside Cargo output.
Node uses a shallow partial clone and sparse checkout of `test/`, `tools/`,
`benchmark/`, `src/node_version.h`, and `LICENSE`. WPT retains a full shallow checkout for official
manifest discovery. The complete Node Git index remains available for counts. The pins come
from the existing Node URL and WPT manifests. Acquisition verifies the origin,
commit, tracked contents, license, and Node source version. Upstream source and
license files remain together. Do not commit these checkouts.

If the old `target/compatibility/sources` cache already exists and the new path does
not, move it to `artifacts/compatibility/sources` to avoid downloading WPT again.
You can reuse a full Node checkout. New checkouts use sparse checkout. Acquiring again
adds paths that an older sparse checkout lacks, fetching only their files.

Inventory and execution use the acquired files offline. Python 3.9 or newer and Git
are required. WPT manifest generation uses its vendored libraries and a checksum-pinned copy of
PyYAML, matching the upstream requirements. Acquisition caches the Python sources
and license without pip. The inventory step does not download a pregenerated manifest. Node discovery calls
the pinned official runner's suite configurations, including non-parallel suites.
Native implementation test translation units are recorded separately. Fixture and
support files contribute to the source-file total, not the test-file denominator.

WPT retains Test262 and the `js/` and `bigint/` language tests in the upstream
inventory as not applicable. LibJS owns language conformance. WebAssembly tests
remain applicable to Tuki's runtime integration. Missing Web APIs and unavailable
execution drivers still count against overall progress.

To update a pin, update the existing curated manifest and checksums, the pinned
Node version in `tests/runner/runtimes.mjs` and workflows where relevant, then
acquire and regenerate the inventories. A revision change creates a distinct
historical comparison point. Never edit an acquired checkout to make a test pass.

See the website's compatibility measurement guide for execution, scoring, report
storage, and infrastructure limitations.

## Commands

```sh
pnpm test:compatibility --suite node --runtime ./target/release/tuki \
    --node-reference /path/to/node-24.22.1 --jobs 1 \
    --build-config release-default --report target/compatibility/node.json

pnpm test:compatibility --suite wpt --runtime ./target/release/tuki --jobs 1 \
    --build-config release-default --report target/compatibility/wpt.json

node tests/compatibility/manage.mjs export /path/to/data \
    target/compatibility/node.json target/compatibility/wpt.json

COMPATIBILITY_DATA_DIR=/path/to/data pnpm --dir apps/website build
```

Use `--inventory-only`, `--filter`, `--limit`, and `--shard 1/N` for partial runs.
Start with one worker on a workstation. Native recursive copies use copy-on-write
where supported and release the reference tree before copying the Tuki tree. The
runner displays file progress on stderr. Node fixtures can still consume substantial
CPU and filesystem activity. The dedicated workflow applies container resource limits.

The full guide is [compatibility reporting](../../apps/website/content/docs/compatibility-reporting.mdx).

### WPT server and test hosts

WPT runs start the upstream server from the pinned checkout. It listens on
127.0.0.1 with ports chosen at startup, and serves HTTP, HTTPS, HTTP/2 and
WebSocket resources with the upstream pregenerated certificates. Tests load their
scripts, fixtures and substitution-processed resources through it, so nothing is
fetched from the public internet.

Every WPT host name must resolve to 127.0.0.1. Print the names with:

```sh
node tests/compatibility/wpt-server.mjs hosts
```

Add them to your hosts file, or pass `--wpt-host web-platform.localhost` on systems
where every `*.localhost` name resolves to the loopback interface, as on macOS. The
CI workflow passes them to the offline container as `--add-host` options. The runner
checks every name before it starts and stops with an error if one does not resolve.

### Node helper initialization and version metadata

Reports read the actual release version from `process.versions.tuki`, not the
Node compatibility value `process.version`. Recognized TypeError or ReferenceError
failures at the beginning of the pinned upstream `test/common/index.js` are
reported as blocked helper initialization, rather than a test assertion failure.
They remain in the applicable inventory and are not treated as passes. The reference
Node fixtures are unmodified. In Tuki's isolated fixture copy, the shared helper
checks for the crypto API instead of an OpenSSL version. OpenSSL-specific helper
queries still report OpenSSL as unavailable if the runtime does not link it. The runner also disables
the helper's automatic flag respawn because it already translates flags and applies
environment metadata. Test assertions and completion checks remain unchanged.
A skip on Tuki after a pass on reference Node is reported as blocked, not as a
platform skip.
Before each Node execution shard, both runtimes must pass an isolated smoke test
loading its respective common helper (original for Node, adapted for Tuki) and exiting normally. A shared bootstrap or
exit-hook failure stops the shard before it can produce misleading measurements.

## CI measurement selection

The `Comprehensive compatibility` workflow supports `node`, `wpt`, `npm`,
`benchmark`, and `all`. All runs all four suites. Shard and filter affect only
Node and WPT. The npm job uses the pinned smoke suite and independently verifies
binary metadata. The benchmark job uses one dedicated runner for URL/startup and
native HTTP comparisons against Node, Bun, and Deno (actual executable versions
and hashes are recorded). HTTP uses three trials at 10, 100, 256, 512 and 1024
connections. The measurements compare runtimes on the same host and do not establish server capacity.

The aggregate job publishes snapshots and the latest benchmark catalog to the
`compatibility` branch under `data/`. Selecting a different suite preserves
previous benchmark data. The documentation workflow copies this directory into
its static build. Historical checked-in benchmark reports are retained as research
records, not used as dashboard fallbacks. A benchmark-only run can initialize an
empty compatibility catalog. No numbers are shown until a measurement is published.
