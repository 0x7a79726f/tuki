import fs from 'node:fs/promises';
import path from 'node:path';
import { mergeReports, exportSnapshot } from './report.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: ci-aggregate.mjs INPUT OUTPUT');
const groups = new Map();
for (const artifact of (await fs.readdir(input)).sort()) {
    if (!/^compatibility-results-(node|wpt)-\d+$/.test(artifact)) continue;
    for (const name of (await fs.readdir(path.join(input, artifact))).sort()) {
        if (!/^(?:node|wpt)-\d+-\d+\.json$/.test(name)) continue;
        const report = JSON.parse(await fs.readFile(path.join(input, artifact, name), 'utf8'));
        const suite = report.inventory.source.suite;
        if (!groups.has(suite)) groups.set(suite, []);
        groups.get(suite).push(report);
    }
}
if (!groups.size) throw new Error('No compatibility reports were produced');
for (const reports of groups.values()) {
    await exportSnapshot(mergeReports(reports), output);
}
