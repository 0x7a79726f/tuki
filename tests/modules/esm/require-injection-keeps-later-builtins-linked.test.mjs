// META: {"runtimes":["tuki"]}
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { test } from '../../harness/mod.mjs';

// The injected require() loads the CommonJS loader while the importing graph is still
// evaluating. Built-ins later in that graph must keep their native bindings.
test('require injection keeps later built-ins linked', () => {
    const main = fileURLToPath(
        new URL('./fixtures/require-before-builtin/main.mjs', import.meta.url),
    );
    const result = spawnSync(process.execPath, [main], { encoding: 'utf8' });

    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'uses require function\nmain true\n');
    assert.equal(result.status, 0);
});
