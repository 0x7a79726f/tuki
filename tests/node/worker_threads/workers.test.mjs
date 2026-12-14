import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
    Worker,
    MessageChannel,
    BroadcastChannel,
    receiveMessageOnPort,
    isMainThread,
} from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

test('message channels clone cyclic graphs and deliver messages', async () => {
    assert.equal(isMainThread, true);
    const { port1, port2 } = new MessageChannel();
    const cyclic = { n: 123n, view: new Uint8Array([1, 2, 3]) };
    cyclic.self = cyclic;
    port1.postMessage(cyclic);
    const packet = receiveMessageOnPort(port2).message;
    assert.equal(packet.self, packet);
    assert.equal(packet.n, 123n);
    assert.deepEqual([...packet.view], [1, 2, 3]);
    const incoming = once(port2, 'message');
    port1.postMessage('async');
    assert.deepEqual(await incoming, ['async']);
    port1.close();
    port2.close();
});

test('broadcast channels deliver messages to other subscribers', async () => {
    const first = new BroadcastChannel('worker-test');
    const second = new BroadcastChannel('worker-test');
    const broadcast = new Promise((resolve) => {
        second.onmessage = (event) => resolve(event.data);
    });
    first.postMessage({ ok: true });
    assert.deepEqual(await broadcast, { ok: true });
    first.close();
    second.close();
});

test('workers receive data and exit after closing their parent port', async () => {
    const worker = new Worker(
        `
        import { parentPort, workerData, isMainThread, threadId } from 'node:worker_threads';
        parentPort.on('message', n => {
            parentPort.postMessage({ n: n + workerData, isMainThread, threadId });
            parentPort.close();
        });
    `,
        { eval: true, workerData: 5 },
    );
    const result = once(worker, 'message');
    const exit = once(worker, 'exit');
    worker.postMessage(37);
    const [message] = await result;
    assert.equal(message.n, 42);
    assert.equal(message.isMainThread, false);
    assert.ok(message.threadId > 0);
    assert.deepEqual(await exit, [0]);
});

test('terminating a busy worker resolves after it exits', async () => {
    const spinning = new Worker('while (true) {}', { eval: true });
    await once(spinning, 'online');
    assert.equal(await spinning.terminate(), 1);
});
