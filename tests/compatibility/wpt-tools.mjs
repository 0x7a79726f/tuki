import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { root } from '../runner/runtimes.mjs';
import { execute } from '../runner/execute.mjs';

const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function configuration() {
    return JSON.parse(
        await fs.readFile(path.join(root, 'tests/compatibility/wpt-tools.json'), 'utf8'),
    );
}

export async function verifyWptTools(cache) {
    const pin = await configuration();
    const directory = path.join(cache, 'tools', `pyyaml-${pin.version}-${pin.sha256}`);
    const files = JSON.parse(await fs.readFile(path.join(directory, 'files.json'), 'utf8'));
    if (!files.LICENSE || !files['lib/yaml/__init__.py'])
        throw new Error('Incomplete WPT YAML tool cache');
    for (const [relative, expected] of Object.entries(files)) {
        if (relative.split('/').includes('..') || path.isAbsolute(relative))
            throw new Error('Invalid cached tool path');
        const actual = checksum(await fs.readFile(path.join(directory, relative)));
        if (actual !== expected)
            throw new Error('WPT YAML tool cache has changed; acquire sources again');
    }
    return path.join(directory, 'lib');
}

export async function acquireWptTools(cache, source) {
    const pin = await configuration();
    const requirements = await fs.readFile(
        path.join(source, 'tools/manifest/requirements.txt'),
        'utf8',
    );
    if (!requirements.split(/\r?\n/).includes(`pyyaml==${pin.version}`)) {
        throw new Error('Update the YAML source lock to match the pinned WPT requirements');
    }
    const parent = path.join(cache, 'tools');
    const directory = path.join(parent, `pyyaml-${pin.version}-${pin.sha256}`);
    try {
        return await verifyWptTools(cache);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    await fs.mkdir(parent, { recursive: true });
    const temporary = await fs.mkdtemp(path.join(parent, 'yaml-download-'));
    try {
        const response = await fetch(pin.url, { signal: AbortSignal.timeout(60000) });
        if (!response.ok) throw new Error(`YAML source download failed: ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (checksum(bytes) !== pin.sha256) throw new Error('YAML source checksum mismatch');
        const archive = path.join(temporary, 'source.tar.gz');
        const extracted = path.join(temporary, 'extracted');
        await fs.writeFile(archive, bytes);
        const result = await execute('python3', [
            path.join(root, 'tests/compatibility/wpt-tools.py'),
            archive,
            extracted,
        ]);
        if (result.failure || result.signal || result.code !== 0)
            throw new Error('Cannot prepare the pinned YAML parser');
        await fs.rename(extracted, directory);
    } finally {
        await fs.rm(temporary, { recursive: true, force: true });
    }
    return verifyWptTools(cache);
}
