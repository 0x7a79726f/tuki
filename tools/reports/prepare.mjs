import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from '../../tests/runner/runtimes.mjs';
import { prepareWebsite } from '../../tests/compatibility/prepare-website.mjs';
import { writeJson } from '../../tests/compatibility/report.mjs';
import { exportBenchmarks } from './benchmarks.mjs';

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
const compatibilitySource =
    process.env.COMPATIBILITY_DATA_DIR ?? (await existing(path.join(reports, 'compatibility')));
await prepareWebsite(compatibilitySource, path.join(publicDirectory, 'compatibility-data'));

const benchmarkSource =
    process.env.BENCHMARK_DATA_FILE ??
    (await existing(path.join(reports, 'benchmarks/public/catalog.json')));
const benchmarkOutput = path.join(publicDirectory, 'benchmark-data/catalog.json');
if (benchmarkSource) {
    const catalog = JSON.parse(await fs.readFile(benchmarkSource, 'utf8'));
    if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.datasets)) {
        throw new Error('Unsupported exported benchmark catalog');
    }
    await writeJson(benchmarkOutput, catalog);
} else {
    await exportBenchmarks(
        [
            {
                file: path.join(root, 'docs/benchmarks/url.json'),
                sourceFile: 'docs/benchmarks/url.json',
                id: 'url-historical',
                title: 'URL, historical Rust pattern backend',
                historical: true,
            },
            {
                file: path.join(root, 'docs/benchmarks/url-ada.json'),
                sourceFile: 'docs/benchmarks/url-ada.json',
                id: 'url-ada-historical',
                title: 'URL, historical Ada consolidation',
                historical: true,
            },
        ],
        benchmarkOutput,
    );
}
