// META: {"runtimes":["tuki"]}
import { Worker, locks } from 'node:worker_threads';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('worker threads share the navigator lock manager and release locks on termination', async () => {
    equal(locks, navigator.locks);
    const worker = new Worker(new URL('./fixtures/locks.mjs', import.meta.url));
    try {
        equal((await once(worker, 'message'))[0], 'held');
        equal(await locks.request('worker-lock', { ifAvailable: true }, (lock) => lock), null);
        const pending = locks.request('worker-lock', () => 'acquired');
        await worker.terminate();
        equal(await pending, 'acquired');
    } finally {
        await worker.terminate();
    }
});
