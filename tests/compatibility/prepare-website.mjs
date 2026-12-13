import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { root } from '../runner/runtimes.mjs';
import { writeJson } from './report.mjs';

function contained(directory, filename) {
    const relative = path.relative(directory, filename);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function prepareWebsite(source, destination) {
    const destinationPath = path.resolve(destination);
    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    const parent = await fs.realpath(path.dirname(destinationPath));
    const resolvedDestination = path.join(parent, path.basename(destinationPath));
    const directory = source ? await fs.realpath(source) : undefined;
    if (
        directory &&
        (directory === resolvedDestination ||
            contained(directory, resolvedDestination) ||
            contained(resolvedDestination, directory))
    ) {
        throw new Error('Compatibility source and public output directories must not overlap');
    }
    await fs.mkdir(path.dirname(resolvedDestination), { recursive: true });
    const temporary = await fs.mkdtemp(
        path.join(path.dirname(resolvedDestination), '.compatibility-data-'),
    );
    try {
        if (directory) {
            const catalog = JSON.parse(
                await fs.readFile(path.join(directory, 'catalog.json'), 'utf8'),
            );
            if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.reports)) {
                throw new Error('Unsupported compatibility catalog');
            }
            async function copyFile(relative) {
                if (
                    !/^[a-zA-Z0-9_./-]+\.json$/.test(relative) ||
                    relative.split('/').includes('..')
                ) {
                    throw new Error('Invalid static compatibility data path');
                }
                const filename = await fs.realpath(path.join(directory, relative));
                if (!contained(directory, filename))
                    throw new Error('Static data escapes its source directory');
                const destinationFile = path.join(temporary, relative);
                await fs.mkdir(path.dirname(destinationFile), { recursive: true });
                await fs.copyFile(filename, destinationFile);
            }
            // Only referenced sanitized summaries and detail chunks are public.
            // Raw logs or unrelated files alongside the catalog are never copied.
            for (const report of catalog.reports) {
                await copyFile(report.summary);
                const summary = JSON.parse(
                    await fs.readFile(path.join(temporary, report.summary), 'utf8'),
                );
                if (summary.schemaVersion !== 1) throw new Error('Unsupported static summary');
                for (const chunks of Object.values(summary.details)) {
                    for (const chunk of chunks) await copyFile(chunk);
                }
            }
            await writeJson(path.join(temporary, 'catalog.json'), catalog);
        } else {
            await writeJson(path.join(temporary, 'catalog.json'), {
                schemaVersion: 1,
                reports: [],
                latest: {},
            });
        }
        await fs.rm(resolvedDestination, { recursive: true, force: true });
        await fs.rename(temporary, resolvedDestination);
    } finally {
        await fs.rm(temporary, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await prepareWebsite(
        process.env.COMPATIBILITY_DATA_DIR,
        path.join(root, 'apps/website/public/compatibility-data'),
    );
}
