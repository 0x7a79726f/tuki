import fs from 'node:fs/promises';
import { mergeReports, writeJson, exportSnapshot } from './report.mjs';

const [command, output, ...inputs] = process.argv.slice(2);
if (!['merge', 'export'].includes(command) || !output || !inputs.length) {
    throw new Error(
        'Usage: node tests/compatibility/manage.mjs merge OUTPUT REPORT... | export DIRECTORY REPORT...',
    );
}
const reports = await Promise.all(
    inputs.map(async (file) => JSON.parse(await fs.readFile(file, 'utf8'))),
);
if (command === 'merge') await writeJson(output, mergeReports(reports));
else
    for (const report of reports) console.log(JSON.stringify(await exportSnapshot(report, output)));
