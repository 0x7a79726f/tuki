import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from './runtimes.mjs';

export async function discover(directory) {
    const result = [];
    async function visit(current) {
        for (const entry of await fs.readdir(current, { withFileTypes: true })) {
            if (['node_modules', 'fixtures', 'vendor'].includes(entry.name)) continue;

            const filename = path.join(current, entry.name);
            if (entry.isDirectory()) await visit(filename);
            else if (entry.name.endsWith('.test.mjs')) result.push(filename);
        }
    }
    await visit(directory);

    return result.sort();
}

export async function conformanceCases() {
    const suites = ['runtime', 'web', 'node', 'modules', 'harness'];

    const result = [];

    for (const suite of suites) {
        const directory = path.join(root, 'tests', suite);

        for (const filename of await discover(directory)) {
            const metadata = await readMetadata(filename);

            result.push({
                id: path.relative(root, filename).replaceAll('\\', '/'),
                suite,
                file: filename,
                kind: 'harness',
                runtimes: ['tuki', 'node', 'generic'],
                ...metadata,
            });
        }
    }

    const scenarios = JSON.parse(
        await fs.readFile(path.join(root, 'tests/scenarios.json'), 'utf8'),
    );

    for (const scenario of scenarios)
        result.push({ ...scenario, kind: 'scenario', file: path.join(root, scenario.file) });

    const ids = new Set();

    for (const entry of result) {
        if (ids.has(entry.id)) throw new Error(`Duplicate scenario: ${entry.id}`);

        ids.add(entry.id);
    }

    return result.sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

async function readMetadata(filename) {
    const source = await fs.readFile(filename, 'utf8');

    const line = source.split('\n').find((line) => line.startsWith('// META: '));

    return line ? JSON.parse(line.slice('// META: '.length)) : {};
}
