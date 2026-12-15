import assert from 'node:assert/strict';
import { once } from 'node:events';
import { MessageChannel, Worker } from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

// The tests listen for a worker's exit before awaiting its message, because Node can
// deliver the last message and emit exit in the same callback.

test('workerData and messages share SharedArrayBuffer memory with a worker', async () => {
    const shared = new SharedArrayBuffer(16);
    const words = new Int32Array(shared);
    const worker = new Worker(
        `
        const { parentPort, workerData } = require('node:worker_threads');
        const words = new Int32Array(workerData.shared);
        Atomics.store(words, 1, 7);
        parentPort.once('message', ({ signal }) => {
            const flag = new Int32Array(signal);
            Atomics.wait(flag, 0, 0);
            Atomics.store(words, 2, Atomics.load(flag, 0) + 1);
            parentPort.postMessage({ buffers: [signal, signal] });
        });
        `,
        { eval: true, workerData: { shared } },
    );

    worker.postMessage({ signal: shared });
    setTimeout(() => {
        Atomics.store(words, 0, 41);
        Atomics.notify(words, 0);
    }, 20);
    const [{ buffers }] = await once(worker, 'message');

    assert.deepEqual(Array.from(words), [41, 7, 42, 0]);
    assert.equal(buffers[0], buffers[1]);
    assert.notEqual(buffers[0], shared);

    new Int32Array(buffers[0])[3] = 9;
    assert.equal(words[3], 9);

    await worker.terminate();
});

test('a SharedArrayBuffer outlives the worker that created it', async () => {
    const worker = new Worker(
        `
        const { parentPort } = require('node:worker_threads');
        const shared = new SharedArrayBuffer(8);
        new Uint8Array(shared).fill(3);
        parentPort.postMessage(shared);
        `,
        { eval: true },
    );
    const exited = once(worker, 'exit');
    const [shared] = await once(worker, 'message');
    await exited;

    assert.deepEqual(Array.from(new Uint8Array(shared)), [3, 3, 3, 3, 3, 3, 3, 3]);
});

test('a MessagePort shares SharedArrayBuffer memory', async () => {
    const { port1, port2 } = new MessageChannel();
    const shared = new SharedArrayBuffer(4);

    port1.postMessage(shared);
    const [received] = await once(port2, 'message');
    new Uint8Array(received)[0] = 5;

    assert.equal(new Uint8Array(shared)[0], 5);
    port1.close();
});
