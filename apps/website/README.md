# Tuki website

The existing Next.js and Fumadocs application exports static documentation and compatibility
dashboards. Content lives under `content/docs`; shared layouts and report components live
under `src`. The site uses system fonts and requires no hosted search service.

```sh
pnpm install --frozen-lockfile
pnpm --dir apps/website dev
pnpm --dir apps/website types:check
pnpm --dir apps/website build
```

The build writes `out`. Serve that directory with a static host. Set `NEXT_PUBLIC_SITE_URL`
to the final site origin when known, for absolute metadata URLs. No external hosting account
is configured by this repository change.

## Compatibility reports

Routes are `/compatibility`, `/compatibility/web`, `/compatibility/node`, and
`/compatibility/npm`. `/benchmarks` links to methods and historical measurements.

Supply an already exported compatibility-data directory when building:

```sh
COMPATIBILITY_DATA_DIR=/absolute/path/to/compatibility-data pnpm --dir apps/website build
```

The directory contains `catalog.json` and the snapshot hierarchy exported by
`tests/compatibility/manage.mjs`. The prebuild copies it into ignored static public assets.
When no explicit directory is supplied, builds use `artifacts/reports/compatibility` if it exists.
Without a supplied or locally generated report, the site shows an empty state. Builds never run compatibility tests
or acquire upstream sources. Detailed results load by group, separately from summaries.

The comprehensive workflow uploads `compatibility-site-data` independently of raw logs.
Download that artifact or use a separately maintained data checkout. Historical data does
not belong in the main branch. See the [measurement guide](content/docs/compatibility-reporting.mdx)
for acquisition, sharding, merging, retention, scoring, and infrastructure limits.

## Generating local chart data

Build a release binary, then run the existing upstream adapters and URL benchmark serially:

```sh
cargo build -p tuki-cli --release --locked --jobs 1
pnpm reports:generate ./target/release/tuki /absolute/path/to/node-24.22.1
pnpm --dir apps/website build
```

Generation acquires and verifies pinned upstream sources. It runs up to eight upstream Node
files in each of four subsystems, the supported WPT shell projections, and the pinned npm
smoke fixtures. The full inventories remain visible. Node results are partial. One real
snapshot appears as a point; later measurements extend the history.

The URL benchmark uses seven workload rounds and 21 empty-module startup samples per
runtime, with matching workloads and output checksums. Fresh samples and older recorded
release datasets remain separate. Unknown historical dates and runtime commits stay unknown.

`artifacts/reports` is ignored by Git and survives `cargo clean`. It contains exported
compatibility snapshots, benchmark aggregates, and private reports and logs. Prebuild uses
those exports automatically. `BENCHMARK_DATA_FILE` can select another exported benchmark
catalog. Without fresh data, the benchmark page uses the recorded historical URL datasets.
Only sanitized exports are copied into the static website.

## GitHub Pages

The comprehensive compatibility workflow publishes sanitized report snapshots to the
`compatibility` data branch under `data/`, retaining the existing catalog and pruning
old snapshots. The Documentation workflow checks whether Pages is configured with
GitHub Actions as its source, imports the published catalog, and deploys the static
site after successful comprehensive measurements or documentation changes. No Pages
configuration is changed automatically. Local builds still prefer explicitly supplied
or locally generated data. To use the published data locally:

```sh
git fetch origin refs/heads/compatibility
mkdir -p artifacts/reports/compatibility
git archive FETCH_HEAD:data | tar -xf - -C artifacts/reports/compatibility
pnpm --dir apps/website dev
```
