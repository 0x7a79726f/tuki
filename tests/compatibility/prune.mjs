import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './report.mjs';

const [directory, limitValue = '52'] = process.argv.slice(2);
const limit = Number(limitValue);
if (!directory || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('Usage: prune.mjs DATA_DIRECTORY SNAPSHOTS_PER_SERIES');
}
const catalog = JSON.parse(await fs.readFile(path.join(directory, 'catalog.json'), 'utf8'));
const retained = new Set(Object.values(catalog.latest));
const series = new Map();
for (const entry of [...catalog.reports].reverse()) {
    const count = series.get(entry.key) ?? 0;
    if (count < limit) retained.add(entry.snapshotId);
    series.set(entry.key, count + 1);
}
for (const entry of catalog.reports) {
    if (retained.has(entry.snapshotId)) continue;
    const relative = path.posix.dirname(entry.summary);
    if (!/^snapshots\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(relative)) {
        throw new Error('Invalid snapshot directory in catalog');
    }
    await fs.rm(path.join(directory, relative), { recursive: true, force: true });
}
catalog.reports = catalog.reports.filter((entry) => retained.has(entry.snapshotId));
await writeJson(path.join(directory, 'catalog.json'), catalog);
