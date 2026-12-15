import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import workerThreads from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

const { receiveMessageOnPort } = workerThreads;

test('worker_threads exports the global messaging classes', () => {
    assert.equal(workerThreads.MessageChannel, globalThis.MessageChannel);
    assert.equal(workerThreads.MessagePort, globalThis.MessagePort);
    assert.equal(workerThreads.BroadcastChannel, globalThis.BroadcastChannel);

    const { port1, port2 } = new MessageChannel();

    assert.ok(port1 instanceof EventTarget);
    assert.ok(!(port1 instanceof EventEmitter));
    assert.throws(() => new MessagePort(), TypeError);

    port1.close();
    port2.close();
});

test('on() listeners receive message data and event listeners receive events', async () => {
    const { port1, port2 } = new MessageChannel();
    const received = [];

    port2.addEventListener('message', (event) => {
        received.push(['event', event instanceof MessageEvent, event.data]);
    });
    port2.on('message', (data) => received.push(['on', data]));
    port2.onmessage = (event) => received.push(['onmessage', event.data]);

    assert.equal(port2.listenerCount('message'), 3);
    // Node also lists its internal listener events.
    assert.ok(port2.eventNames().includes('message'));

    port1.postMessage({ value: 1 });
    await once(port2, 'message');

    assert.deepEqual(received, [
        ['event', true, { value: 1 }],
        ['on', { value: 1 }],
        ['onmessage', { value: 1 }],
    ]);

    port1.close();
});

test('message listeners ref the port until the last one is removed', () => {
    const { port1, port2 } = new MessageChannel();
    const onMessage = () => {};
    const onEvent = () => {};

    port1.on('message', onMessage);
    port1.addEventListener('message', onEvent);
    assert.equal(port1.hasRef(), true);

    port1.off('message', onMessage);
    assert.equal(port1.hasRef(), true);

    port1.removeEventListener('message', onEvent);
    assert.equal(port1.hasRef(), false);

    port1.close();
    port2.close();
});

test('once() listeners run for one message', async () => {
    const { port1, port2 } = new MessageChannel();
    const received = [];

    port2.once('message', (data) => received.push(data));
    port1.postMessage('first');
    port1.postMessage('second');
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.deepEqual(received, ['first']);
    assert.equal(port2.listenerCount('message'), 0);
    assert.equal(port2.hasRef(), false);

    port1.close();
});

test('emit() dispatches other event types as CustomEvent', () => {
    const { port1, port2 } = new MessageChannel();
    const received = [];

    port1.addEventListener('custom', (event) => {
        received.push(['event', event instanceof CustomEvent, event.detail]);
    });
    port1.on('custom', (value) => received.push(['on', value]));

    assert.equal(port1.emit('custom', 'value'), true);
    assert.equal(port1.emit('unlistened', 'value'), false);
    assert.deepEqual(received, [
        ['event', true, 'value'],
        ['on', 'value'],
    ]);

    port1.close();
    port2.close();
});

test('closing a port fires close on both ports', async () => {
    const { port1, port2 } = new MessageChannel();
    port2.on('message', () => {});
    const closed = Promise.all([once(port1, 'close'), once(port2, 'close')]);

    port1.close();

    await closed;
});

test('receiveMessageOnPort() takes a queued message', async () => {
    const { port1, port2 } = new MessageChannel();

    port1.postMessage('queued');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(receiveMessageOnPort(port2), { message: 'queued' });
    assert.equal(receiveMessageOnPort(port2), undefined);

    port1.close();
    port2.close();
});

test('BroadcastChannel ref() and unref() return the channel', () => {
    const channel = new BroadcastChannel('message-port-interface');

    assert.equal(channel.unref(), channel);
    assert.equal(channel.ref(), channel);

    channel.close();
});
