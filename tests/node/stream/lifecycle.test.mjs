import { Readable, Writable, Duplex } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { text } from 'node:stream/consumers';
import { once } from 'node:events';
import { test, assert, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

test('destroy waits for asynchronous construction before releasing resources', async () => {
    const events = [];
    let constructed;
    const started = new Promise((resolve) => {
        constructed = resolve;
    });
    let finishConstruction;
    const stream = new Writable({
        construct(callback) {
            events.push('construct');
            finishConstruction = callback;
            constructed();
        },
        write(chunk, encoding, callback) {
            callback();
        },
        destroy(error, callback) {
            events.push('destroy');
            callback(error);
        },
    });
    await started;
    const closed = once(stream, 'close');
    stream.destroy();
    equal(events.join(','), 'construct');
    finishConstruction();
    await closed;
    equal(events.join(','), 'construct,destroy');
});

test('cancelling a Web adapter interrupts a pending Node read', async () => {
    const source = new Readable({ read() {} });
    const web = Readable.toWeb(source);
    const reader = web.getReader();
    const pending = reader.read();
    await Promise.resolve();
    await reader.cancel();
    equal((await pending).done, true);
    equal(source.destroyed, true);
    reader.releaseLock();
});

test('Web adapter forwards errors before the first read', async () => {
    const failure = new Error('adapter failure');
    const source = new Readable({ read() {} });
    const web = Readable.toWeb(source);
    source.destroy(failure);
    const reader = web.getReader();
    await assertRejects(() => reader.read(), { message: failure.message });
    reader.releaseLock();
});

test('finished observes Web Streams without locking them', async () => {
    let controller;
    const stream = new ReadableStream({
        start(value) {
            controller = value;
        },
    });
    const done = finished(stream);
    equal(stream.locked, false);
    const reader = stream.getReader();
    controller.close();
    await done;
    reader.releaseLock();
});

test('stream consumers retain decoder state across string chunks', async () => {
    const input = Readable.from([new Uint8Array([0xe2]), 'x', new Uint8Array([0x82, 0xac])]);
    equal(await text(input), 'x€');
});

test('finished observes a locked Web writer and propagates its error', async () => {
    let controller;
    const failure = new Error('sink failed');
    const sink = new WritableStream({
        start(value) {
            controller = value;
        },
    });
    const writer = sink.getWriter();
    const completion = finished(sink);
    controller.error(failure);
    await assertRejects(() => completion, { message: failure.message });
    await assertRejects(() => writer.closed, { message: failure.message });
    writer.releaseLock();
});

test('Web readable adapters copy binary chunks and count queue bytes', async () => {
    const original = new Uint8Array([65]);
    const source = new Readable({
        read() {
            this.push(original);
            this.push(null);
        },
    });
    const reader = Readable.toWeb(source).getReader();
    const first = await reader.read();
    original[0] = 66;
    equal(first.value[0], 65);
    equal((await reader.read()).done, true);
    reader.releaseLock();

    let delivered = 0;
    const bounded = new Readable({
        highWaterMark: 16,
        read() {
            this.push(new Uint8Array(8));
        },
    });
    bounded.on('data', () => {
        delivered++;
    });
    const web = Readable.toWeb(bounded);
    await new Promise((resolve) => setImmediate(resolve));
    assert(delivered > 0 && delivered <= 2);
    await web.cancel();
});
