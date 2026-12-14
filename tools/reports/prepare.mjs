import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from '../../tests/runner/runtimes.mjs';
import { prepareWebsite } from '../../tests/compatibility/prepare-website.mjs';
import { writeJson } from '../../tests/compatibility/report.mjs';
import { currentBenchmarkCatalog } from './current-benchmarks.mjs';

async function existing(filename) {
    try {
        await fs.access(filename);
        return filename;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
    }
}

const reports = path.join(root, 'artifacts/reports');
const publicDirectory = path.join(root, 'apps/website/public');
// Publish the canonical installer scripts with the static website.
await fs.mkdir(publicDirectory, { recursive: true });
for (const installer of ['install.sh', 'install.ps1']) {
    await fs.copyFile(path.join(root, 'scripts', installer), path.join(publicDirectory, installer));
}

const compatibilitySource =
    process.env.COMPATIBILITY_DATA_DIR ?? (await existing(path.join(reports, 'compatibility')));
await prepareWebsite(compatibilitySource, path.join(publicDirectory, 'compatibility-data'));

// GitHub Pages restores data/ from the compatibility branch before building.
// An explicit override supports local measurements; there are no historical fallbacks.
const benchmarkSource =
    process.env.BENCHMARK_DATA_FILE ??
    (compatibilitySource &&
        (await existing(path.join(compatibilitySource, 'benchmarks/catalog.json')))) ??
    (await existing(path.join(reports, 'benchmarks/public/catalog.json')));
const benchmarkOutput = path.join(publicDirectory, 'benchmark-data/catalog.json');
const catalog = benchmarkSource
    ? currentBenchmarkCatalog(JSON.parse(await fs.readFile(benchmarkSource, 'utf8')))
    : { schemaVersion: 1, datasets: [] };
await writeJson(benchmarkOutput, catalog);
