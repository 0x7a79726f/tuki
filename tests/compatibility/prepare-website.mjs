import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from '../runner/runtimes.mjs';

// Website builds consume an already exported artifact or a separately maintained
// data checkout. They never acquire upstream sources or execute tests.
const destination = path.join(root, 'apps/website/public/compatibility-data');
const source = process.env.COMPATIBILITY_DATA_DIR;
await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(destination, { recursive: true });
if (source) {
    const directory = path.resolve(source);
    const catalog = JSON.parse(await fs.readFile(path.join(directory, 'catalog.json'), 'utf8'));
    if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.reports)) {
        throw new Error('Unsupported compatibility catalog');
    }
    await fs.cp(directory, destination, { recursive: true });
} else {
    await fs.writeFile(
        path.join(destination, 'catalog.json'),
        JSON.stringify({
            schemaVersion: 1,
            reports: [],
            latest: {},
        }) + '\n',
    );
}
