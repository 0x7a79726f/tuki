import fs from 'node:fs/promises';
import path from 'node:path';
import { mergeReports, exportSnapshot, writeJson } from './report.mjs';
import { currentBenchmarkCatalog } from '../../tools/reports/current-benchmarks.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: ci-aggregate.mjs INPUT OUTPUT');
const groups = new Map();
let benchmarks;
for (const artifact of (await fs.readdir(input)).sort()) {
    if (!/^compatibility-results-(node|wpt|npm|benchmark)-\d+$/.test(artifact)) continue;
    for (const name of (await fs.readdir(path.join(input, artifact))).sort()) {
        if (
            name === 'benchmark-catalog.json' &&
            artifact.startsWith('compatibility-results-benchmark-')
        ) {
            if (benchmarks) throw new Error('Duplicate benchmark catalog');
            benchmarks = currentBenchmarkCatalog(
                JSON.parse(await fs.readFile(path.join(input, artifact, name), 'utf8')),
            );
            if (!benchmarks.datasets.length) throw new Error('No current benchmark datasets');
            continue;
        }
        if (!/^(?:(?:node|wpt)-\d+-\d+|npm)\.json$/.test(name)) continue;
        const report = JSON.parse(await fs.readFile(path.join(input, artifact, name), 'utf8'));
        const suite = report.inventory.source.suite;
        if (!groups.has(suite)) groups.set(suite, []);
        groups.get(suite).push(report);
    }
}
if (!groups.size && !benchmarks) throw new Error('No measurement reports were produced');
await fs.mkdir(output, { recursive: true });
const catalogPath = path.join(output, 'catalog.json');
try {
    await fs.access(catalogPath);
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await writeJson(catalogPath, { schemaVersion: 1, reports: [], latest: {} });
}
for (const [suite, reports] of groups) {
    if (suite === 'npm') {
        if (reports.length !== 1) throw new Error('Duplicate npm smoke report');
        await exportSnapshot(reports[0], output);
    } else {
        await exportSnapshot(mergeReports(reports), output);
    }
}
if (benchmarks) await writeJson(path.join(output, 'benchmarks/catalog.json'), benchmarks);
