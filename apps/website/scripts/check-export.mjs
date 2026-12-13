import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const website = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(website, 'out');
const required = [
    '/',
    '/docs',
    '/compatibility',
    '/compatibility/web',
    '/compatibility/node',
    '/compatibility/npm',
    '/benchmarks',
];
const failures = new Set();

async function exists(filename) {
    try {
        return (await fs.stat(filename)).isFile();
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        return false;
    }
}

async function resolves(url) {
    const pathname = decodeURIComponent(new URL(url, 'https://static.invalid').pathname);
    const base = path.join(output, pathname);
    return (
        (await exists(base)) ||
        (await exists(`${base}.html`)) ||
        (await exists(path.join(base, 'index.html')))
    );
}

for (const url of required) {
    if (!(await resolves(url))) failures.add(`Missing required route: ${url}`);
}

let pages = 0;
async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.name === '_next') continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) await visit(filename);
        else if (entry.name.endsWith('.html')) {
            pages++;
            const source = await fs.readFile(filename, 'utf8');
            for (const match of source.matchAll(/href="(\/[^"#?]*)/g)) {
                if (match[1].startsWith('//')) continue;
                if (!(await resolves(match[1])))
                    failures.add(`${path.relative(output, filename)}: ${match[1]}`);
            }
        }
    }
}
await visit(output);
const catalog = JSON.parse(
    await fs.readFile(path.join(output, 'compatibility-data/catalog.json'), 'utf8'),
);
if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.reports))
    failures.add('Invalid static compatibility catalog');
if (failures.size) throw new Error([...failures].sort().join('\n'));
console.log(
    `Validated ${pages} static HTML pages, internal links, required routes, and the compatibility catalog`,
);
