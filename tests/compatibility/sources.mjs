import fs from 'node:fs/promises';
import path from 'node:path';
import { execute } from '../runner/execute.mjs';
import { root, pinnedNode } from '../runner/runtimes.mjs';
import { acquireWptTools } from './wpt-tools.mjs';

export const cacheRoot = path.join(root, 'target/compatibility/sources');

export async function sourcePin(suite) {
    const filename = suite === 'node' ? 'tests/node/url/manifest.json' : 'tests/wpt/manifest.json';
    const manifest = JSON.parse(await fs.readFile(path.join(root, filename), 'utf8'));

    return {
        suite,
        repository: manifest.upstream,
        revision: manifest.revision,
        ...(suite === 'node' ? { version: pinnedNode.slice(1) } : {}),
    };
}

export async function command(executable, arguments_, options = {}) {
    const output = await execute(executable, arguments_, { timeout: 1200000, ...options });
    if (output.failure || output.signal || output.code !== 0) {
        throw new Error(
            `${executable} failed: ${output.failure ?? output.signal ?? output.code}\n${output.stderr}`,
        );
    }

    return output.stdout.trim();
}

export function sourceDirectory(pin) {
    return path.join(cacheRoot, `${pin.suite}-${pin.revision}`);
}

export async function verifySource(pin) {
    const directory = sourceDirectory(pin);
    try {
        if (!(await fs.stat(directory)).isDirectory()) {
            throw new Error(`Source cache is not a directory: ${directory}`);
        }
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        throw new Error(
            `Missing upstream source for ${pin.suite}. Run node tests/compatibility/acquire.mjs ${pin.suite} first.`,
        );
    }
    const revision = await command('git', ['rev-parse', 'HEAD'], { cwd: directory });
    const origin = await command('git', ['remote', 'get-url', 'origin'], { cwd: directory });
    const changes = await command('git', ['status', '--porcelain', '--untracked-files=no'], {
        cwd: directory,
    });

    if (revision !== pin.revision || origin !== pin.repository || changes) {
        throw new Error(`Source identity or tracked contents differ for ${pin.suite}`);
    }

    await fs.access(path.join(directory, pin.suite === 'node' ? 'LICENSE' : 'LICENSE.md'));
    if (pin.suite === 'node') {
        const header = await fs.readFile(path.join(directory, 'src/node_version.h'), 'utf8');
        const version = ['MAJOR', 'MINOR', 'PATCH']
            .map((part) => {
                const match = header.match(new RegExp(`#define NODE_${part}_VERSION\\s+(\\d+)`));
                if (!match) throw new Error('Cannot verify Node source version');

                return match[1];
            })
            .join('.');
        if (version !== pin.version)
            throw new Error(`Node pin ${version} differs from ${pin.version}`);
    }

    return directory;
}

export async function acquire(suite) {
    const pin = await sourcePin(suite);
    const directory = sourceDirectory(pin);
    await fs.mkdir(cacheRoot, { recursive: true });

    try {
        await fs.access(directory);
    } catch {
        const temporary = await fs.mkdtemp(path.join(cacheRoot, `${suite}-download-`));

        try {
            await command('git', ['init', temporary]);
            await command('git', ['remote', 'add', 'origin', pin.repository], { cwd: temporary });
            await command('git', ['fetch', '--depth=1', 'origin', pin.revision], {
                cwd: temporary,
            });
            await command(
                'git',
                ['-c', 'core.autocrlf=false', 'checkout', '--detach', 'FETCH_HEAD'],
                {
                    cwd: temporary,
                },
            );
            await fs.rename(temporary, directory);
        } finally {
            await fs.rm(temporary, { recursive: true, force: true });
        }
    }

    await verifySource(pin);
    if (suite === 'wpt') await acquireWptTools(cacheRoot, directory);
    return { ...pin, directory };
}
