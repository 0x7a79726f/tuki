# Comprehensive compatibility measurement

These tools extend `tests/runner`. Curated runtime, differential, npm, and WPT
regression suites remain independent and strict.

## Acquire pinned sources

```sh
node tests/compatibility/acquire.mjs node wpt
```

Git downloads shallow checkouts into `target/compatibility/sources`. The pins come
from the existing Node URL and WPT manifests. Acquisition verifies the origin,
commit, tracked contents, license, and Node source version. Upstream source and
license files remain together. Do not commit these checkouts.

Inventory and execution use the acquired files offline. Python 3.9 or newer and Git
are required. WPT manifest generation uses its vendored Python libraries, without
installing packages or downloading a pregenerated manifest. Node discovery calls
the pinned official runner's suite configurations, including non-parallel suites.
Native implementation test translation units are recorded separately. Fixture and
support files contribute to the source-file total, not the test-file denominator.

To update a pin, update the existing curated manifest and checksums, the pinned
Node version in `tests/runner/runtimes.mjs` and workflows where relevant, then
acquire and regenerate the inventories. A revision change creates a distinct
historical comparison point. Never edit an acquired checkout to make a test pass.

See the website's compatibility measurement guide for execution, scoring, report
storage, and infrastructure limitations.
