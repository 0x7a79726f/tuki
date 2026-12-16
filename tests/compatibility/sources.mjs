import fs from 'node:fs/promises';
import path from 'node:path';
import { execute } from '../runner/execute.mjs';
import { root, pinnedNode } from '../runner/runtimes.mjs';
import { acquireWptTools } from './wpt-tools.mjs';

export const cacheRoot = path.join(root, 'artifacts/compatibility/sources');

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

// Keep the complete Git index for inventory counts, but materialize only the Node
// tests, their discovery tools, and the benchmarks that the benchmark tests run. WPT
// needs its complete tree for its manifest.
const nodePaths = ['/test/', '/tools/', '/benchmark/', '/src/node_version.h', '/LICENSE'];

export async function checkoutSource(pin, directory) {
    await command('git', ['init', directory]);
    const options = { cwd: directory };
    await command('git', ['remote', 'add', 'origin', pin.repository], options);
    if (pin.suite === 'node') {
        await command('git', ['config', 'remote.origin.promisor', 'true'], options);
        await command('git', ['config', 'remote.origin.partialclonefilter', 'blob:none'], options);
        await command('git', ['sparse-checkout', 'set', '--no-cone', ...nodePaths], options);
    }
    await command(
        'git',
        [
            'fetch',
            '--depth=1',
            ...(pin.suite === 'node' ? ['--filter=blob:none'] : []),
            'origin',
            pin.revision,
        ],
        options,
    );
    await command(
        'git',
        ['-c', 'core.autocrlf=false', 'checkout', '--detach', 'FETCH_HEAD'],
        options,
    );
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
    const offline = {
        cwd: directory,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    };
    const revision = await command('git', ['rev-parse', 'HEAD'], offline);
    const origin = await command('git', ['remote', 'get-url', 'origin'], offline);
    const changes = await command(
        'git',
        ['status', '--porcelain', '--untracked-files=no'],
        offline,
    );

    if (revision !== pin.revision || origin !== pin.repository || changes) {
        throw new Error(`Source identity or tracked contents differ for ${pin.suite}`);
    }

    await fs.access(path.join(directory, pin.suite === 'node' ? 'LICENSE' : 'LICENSE.md'));
    if (pin.suite === 'node') {
        // A sparse checkout must contain all inputs to discovery, including native
        // test translation units. Reject a cache with a narrower sparse selection.
        const required = await command(
            'git',
            ['ls-files', '-t', '--', ...nodePaths.map((entry) => entry.replace(/^\/|\/$/g, ''))],
            { ...offline, maxOutput: 64 * 1024 * 1024 },
        );
        if (required.split('\n').some((line) => line.startsWith('S '))) {
            throw new Error('Incomplete Node sparse checkout; reacquire the pinned source');
        }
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

    let cached = true;

    try {
        await fs.access(directory);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        cached = false;
    }

    if (!cached) {
        const temporary = await fs.mkdtemp(path.join(cacheRoot, `${suite}-download-`));

        try {
            console.error(`Acquiring pinned ${suite} source (${pin.revision})`);
            await checkoutSource(pin, temporary);
            await fs.rename(temporary, directory);
        } finally {
            await fs.rm(temporary, { recursive: true, force: true });
        }
    } else if (suite === 'node') {
        // A cache from an older selection gains new paths. Git fetches only their blobs.
        await command('git', ['sparse-checkout', 'set', '--no-cone', ...nodePaths], {
            cwd: directory,
        });
    }

    console.error(`Verifying cached ${suite} source`);
    await verifySource(pin);
    if (suite === 'wpt') await acquireWptTools(cacheRoot, directory);
    return { ...pin, directory };
}
