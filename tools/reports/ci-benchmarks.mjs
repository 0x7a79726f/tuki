import fs from 'node:fs/promises';
import path from 'node:path';
import { metadata } from '../../tests/compatibility/main.mjs';
import { writeJson } from '../../tests/compatibility/report.mjs';
import { exportBenchmarks } from './benchmarks.mjs';
import { currentBenchmarkCatalog } from './current-benchmarks.mjs';

const [runtime, urlFile, httpFile, output] = process.argv.slice(2);
if (!runtime || !urlFile || !httpFile || !output) {
    throw new Error('Usage: ci-benchmarks.mjs TUKI URL_JSON HTTP_JSON OUTPUT');
}
const build = await metadata(
    { executable: path.resolve(runtime) },
    { buildConfig: 'release-default' },
);
const url = JSON.parse(await fs.readFile(urlFile, 'utf8'));
const http = JSON.parse(await fs.readFile(httpFile, 'utf8'));
if (
    url.binaries.tuki.sha256 !== build.build.binarySha256 ||
    http.metadata.runtimeIdentities.tuki !== build.build.binarySha256 ||
    http.metadata.tukiCommit !== build.tuki.commit ||
    http.metadata.libjsRevision !== build.libjsRevision
) {
    throw new Error('Benchmark binary identity differs from the measured release');
}
// A failed trial is report data, but an interrupted/preflight-only run must not
// replace the last complete measurement. Check every planned primary group.
const expectedRuntimes = ['tuki', 'node', 'bun', 'deno'];
const connections = [10, 100, 256, 512, 1024];
for (const runtime of expectedRuntimes) {
    if (!url.binaries[runtime] || !http.metadata.runtimes[runtime]) {
        throw new Error('Missing benchmark runtime: ' + runtime);
    }
    for (const count of connections) {
        const rows = http.summary.filter(
            (row) =>
                row.phase === 'primary' &&
                row.workload === 'native' &&
                row.mode === 'default' &&
                row.runtime === runtime &&
                row.connections === count,
        );
        if (rows.length !== 1 || rows[0].attemptedRuns !== http.config.repetitions) {
            throw new Error(`Incomplete HTTP measurement: ${runtime}/${count}`);
        }
    }
}
if (!http.metadata.finishedAt || http.config.repetitions < 3) {
    throw new Error('Incomplete HTTP benchmark');
}
url.measurement = {
    generatedAt: new Date().toISOString(),
    tuki: build.tuki,
    libjsRevision: build.libjsRevision,
    build: build.build,
};
await writeJson(urlFile, url);
const run = process.env.GITHUB_RUN_ID;
const artifact = run
    ? `GitHub Actions run ${run}, measurement-diagnostics-benchmark`
    : 'Local measurement';
const datasets = await exportBenchmarks(
    [
        {
            file: httpFile,
            sourceFile: `${artifact}/http/results.json`,
            id: 'http-release',
            historical: false,
        },
        {
            file: urlFile,
            sourceFile: `${artifact}/url.json`,
            id: 'url-release',
            title: 'URL and startup, measured release',
            historical: false,
        },
    ],
    output,
);
await writeJson(output, currentBenchmarkCatalog({ schemaVersion: 1, datasets }));
