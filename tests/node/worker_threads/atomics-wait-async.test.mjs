import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

// The tests listen for a worker's exit before awaiting its message, because Node can
// deliver the last message and emit exit in the same callback.

// A pending wait does not keep the event loop alive, so the tests hold it open with a timer.
async function settle(promise) {
    const timer = setTimeout(() => {}, 10_000);

    try {
        return await promise;
    } finally {
        clearTimeout(timer);
    }
}

test('Atomics.waitAsync() times out', async () => {
    const words = new Int32Array(new SharedArrayBuffer(4));
    const { async, value } = Atomics.waitAsync(words, 0, 0, 20);

    assert.equal(async, true);
    assert.equal(await settle(value), 'timed-out');
});

test('Atomics.waitAsync() resolves when another thread notifies it', async () => {
    const words = new Int32Array(new SharedArrayBuffer(4));
    const { value } = Atomics.waitAsync(words, 0, 0);
    const worker = new Worker(
        `
        const { workerData } = require('node:worker_threads');
        const words = new Int32Array(workerData);
        Atomics.store(words, 0, 1);
        Atomics.notify(words, 0);
        `,
        { eval: true, workerData: words.buffer },
    );
    const exited = once(worker, 'exit');

    assert.equal(await settle(value), 'ok');
    await exited;
});

test('Atomics.waitAsync() resolves when the same thread notifies it', async () => {
    const words = new Int32Array(new SharedArrayBuffer(4));
    const { value } = Atomics.waitAsync(words, 0, 0, 60_000);

    Atomics.notify(words, 0);

    assert.equal(await settle(value), 'ok');
});

// As in Node, only other work keeps the process alive for a pending wait.
test('a pending Atomics.waitAsync() does not keep the process alive', () => {
    const source = `
        const words = new Int32Array(new SharedArrayBuffer(4));
        Atomics.waitAsync(words, 0, 0, 20).value.then((result) => console.log(result));
        Atomics.waitAsync(words, 0, 0, 60_000).value.then(() => console.log('kept alive'));
        setTimeout(() => console.log('timer'), 100);
    `;
    const result = spawnSync(process.execPath, ['-e', source], {
        encoding: 'utf8',
        timeout: 10_000,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'timed-out\ntimer\n');
});
