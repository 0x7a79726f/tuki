import assert from 'node:assert/strict';
import { once } from 'node:events';
import v8 from 'node:v8';
import { Worker } from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

test('getHeapStatistics samples the worker heap with the v8 shape', async () => {
    // The worker keeps a large graph alive and waits for the parent to release it.
    const worker = new Worker(
        `
        const { parentPort } = require('node:worker_threads');
        globalThis.retained = Array.from({ length: 200000 }, (_, index) => ({ index }));
        parentPort.postMessage('ready');
        parentPort.once('message', () => process.exit(0));
        `,
        { eval: true },
    );
    await once(worker, 'message');

    const [first, second] = await Promise.all([
        worker.getHeapStatistics(),
        worker.getHeapStatistics(),
    ]);

    assert.deepEqual(Object.keys(first), Object.keys(v8.getHeapStatistics()));
    assert.ok(first.used_heap_size > 1_000_000);
    assert.ok(second.total_heap_size >= second.used_heap_size);

    worker.postMessage('done');
    await once(worker, 'exit');
});

test('getHeapStatistics rejects once the worker has exited', async () => {
    const worker = new Worker('', { eval: true });
    await once(worker, 'exit');

    await assert.rejects(worker.getHeapStatistics(), {
        code: 'ERR_WORKER_NOT_RUNNING',
        message: 'Worker instance not running',
    });
});
