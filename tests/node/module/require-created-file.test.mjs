import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from '../../harness/mod.mjs';

test('require finds files created after a failed resolution', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'require-created-')));
    const require = createRequire(path.join(root, 'index.cjs'));

    try {
        const manifest = path.join(root, 'prerender-manifest.json');
        assert.throws(() => require(manifest), { code: 'MODULE_NOT_FOUND' });
        fs.writeFileSync(manifest, '{"routes":{"/":{}}}');
        assert.deepEqual(require(manifest), { routes: { '/': {} } });
        assert.equal(require.resolve(manifest), manifest);

        assert.throws(() => require('./generated/entry'), { code: 'MODULE_NOT_FOUND' });
        fs.mkdirSync(path.join(root, 'generated'));
        fs.writeFileSync(path.join(root, 'generated', 'entry.json'), '{"value":42}');
        assert.equal(require('./generated/entry').value, 42);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
