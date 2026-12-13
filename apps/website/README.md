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
Without supplied data, the site shows an empty state. Builds never run compatibility tests
or acquire upstream sources. Detailed results load by group, separately from summaries.

The comprehensive workflow uploads `compatibility-site-data` independently of raw logs.
Download that artifact or use a separately maintained data checkout. Historical data does
not belong in the main branch. See the [measurement guide](content/docs/compatibility-reporting.mdx)
for acquisition, sharding, merging, retention, scoring, and infrastructure limits.
