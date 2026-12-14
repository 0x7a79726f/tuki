import { AsyncLocalStorage } from 'node:async_hooks';
import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('message callbacks restore the port context between deliveries', async () => {
    const storage = new AsyncLocalStorage();
    const { port1, port2 } = storage.run('port', () => new MessageChannel());
    const received = [];
    const finished = new Promise((resolve) => {
        port2.on('message', (value) => {
            received.push(storage.getStore());
            storage.enterWith('listener');
            if (value === 2) resolve();
        });
    });

    try {
        port1.postMessage(1);
        port1.postMessage(2);
        await finished;

        equal(received.length, 2);
        equal(received[0], 'port');
        equal(received[1], 'port');
        equal(storage.getStore(), undefined);
    } finally {
        const closed = [once(port1, 'close'), once(port2, 'close')];
        port1.close();
        port2.close();
        await Promise.all(closed);
    }
});

test('worker message callbacks retain the worker creation context', async () => {
    const storage = new AsyncLocalStorage();
    const worker = storage.run(
        'worker',
        () =>
            new Worker(
                `
        const { parentPort } = require('node:worker_threads');

        parentPort.on('message', (value) => {
            parentPort.postMessage(value);
        });
    `,
                { eval: true },
            ),
    );
    const contexts = [];
    worker.on('message', () => {
        contexts.push(storage.getStore());
        storage.enterWith('listener');
    });

    try {
        for (let index = 0; index < 2; index++) {
            const message = once(worker, 'message');
            worker.postMessage(index);
            await message;
        }

        equal(contexts.length, 2);
        for (const context of contexts) equal(context, 'worker');
    } finally {
        await worker.terminate();
    }
});

test('global message ports restore context between event deliveries', async () => {
    const storage = new AsyncLocalStorage();
    const { port1, port2 } = storage.run('web port', () => new globalThis.MessageChannel());
    const contexts = [];
    const finished = new Promise((resolve) => {
        port2.onmessage = (event) => {
            contexts.push(storage.getStore());
            storage.enterWith('listener');
            if (event.data === 2) resolve();
        };
    });

    try {
        port1.postMessage(1);
        port1.postMessage(2);
        await finished;

        equal(contexts.length, 2);
        for (const context of contexts) equal(context, 'web port');
    } finally {
        port1.close();
        port2.close();
    }
});
