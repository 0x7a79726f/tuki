import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import { test } from '../../harness/mod.mjs';

// Runs `source` and returns what it printed. An unreferenced timer prints "alive" only
// if something else keeps the event loop running.
function run(source) {
    const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
}

// emnapi keeps the event loop alive with these methods of the global MessagePort.
test('ref(), unref() and hasRef() report the port reference', () => {
    const { port1, port2 } = new MessageChannel();

    assert.equal(port1.hasRef(), false);
    assert.equal(port1.ref(), undefined);
    assert.equal(port1.hasRef(), true);
    assert.equal(port1.unref(), undefined);
    assert.equal(port1.hasRef(), false);

    port1.close();
    port2.close();
});

test('a referenced port keeps the process alive until it is closed', () => {
    const output = run(`
        const { port1 } = new MessageChannel();
        port1.ref();
        setTimeout(() => {
            console.log('alive');
            port1.close();
        }, 50).unref();
    `);

    assert.equal(output, 'alive\n');
});

test('an unreferenced port lets the process exit', () => {
    const output = run(`
        const { port1 } = new MessageChannel();
        port1.ref();
        port1.unref();
        setTimeout(() => console.log('alive'), 50).unref();
    `);

    assert.equal(output, '');
});
