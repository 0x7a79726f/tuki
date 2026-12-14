import { AsyncLocalStorage } from 'node:async_hooks';
import { fork } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('IPC message listeners cannot change the next message context', async () => {
    const storage = new AsyncLocalStorage();
    const child = storage.run('child', () =>
        fork(new URL('../child_process/fixtures/advanced-ipc.mjs', import.meta.url), [], {
            silent: true,
        }),
    );
    const exited = once(child, 'exit');
    const contexts = [];
    child.on('message', () => {
        contexts.push(storage.getStore());
        storage.enterWith('listener');
    });

    try {
        for (let index = 0; index < 2; index++) {
            const message = once(child, 'message');
            child.send(index);
            await message;
        }

        equal(contexts.length, 2);
        for (const context of contexts) equal(context, 'child');
    } finally {
        if (child.connected) child.disconnect();
        await exited;
    }
});

test('UDP message listeners cannot change the next datagram context', async () => {
    const storage = new AsyncLocalStorage();
    const receiver = storage.run('udp', () => createSocket('udp4'));
    const sender = createSocket('udp4');
    const contexts = [];
    receiver.on('message', () => {
        contexts.push(storage.getStore());
        storage.enterWith('listener');
    });
    const listening = once(receiver, 'listening');
    receiver.bind(0, '127.0.0.1');
    await listening;

    try {
        for (let index = 0; index < 2; index++) {
            const message = once(receiver, 'message');
            sender.send(String(index), receiver.address().port, '127.0.0.1');
            await message;
        }

        equal(contexts.length, 2);
        for (const context of contexts) equal(context, 'udp');
    } finally {
        const closed = [once(receiver, 'close'), once(sender, 'close')];
        receiver.close();
        sender.close();
        await Promise.all(closed);
    }
});
