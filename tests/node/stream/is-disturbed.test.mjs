import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import stream, { Readable, isDisturbed } from 'node:stream';
import { createRequire } from 'node:module';

test('isDisturbed is available from CommonJS, ESM and Readable', () => {
    const require = createRequire(import.meta.url);
    equal(typeof require('stream').isDisturbed, 'function');
    equal(require('node:stream').isDisturbed, isDisturbed);
    equal(stream.isDisturbed, isDisturbed);
    equal(typeof Readable.isDisturbed, 'function');
    equal(isDisturbed(null), false);
    equal(isDisturbed(undefined), false);
});

test('buffered data does not disturb a readable until consumed', () => {
    const readable = new Readable({ read() {} });
    readable.push('abc');
    equal(isDisturbed(readable), false);
    equal(Readable.isDisturbed(readable), false);
    readable.read(0);
    equal(isDisturbed(readable), false);
    equal(readable.read().toString(), 'abc');
    equal(isDisturbed(readable), true);
    equal(Readable.isDisturbed(readable), true);
    readable.destroy();
});

test('destroying an unread readable disturbs it', () => {
    const readable = new Readable({ read() {} });
    equal(isDisturbed(readable), false);
    readable.destroy();
    equal(isDisturbed(readable), true);
});

test('Web Streams are disturbed by reading or cancellation, not locking', async () => {
    const readable = new ReadableStream({
        start(controller) {
            controller.enqueue('abc');
            controller.close();
        },
    });
    equal(isDisturbed(readable), false);
    const reader = readable.getReader();
    equal(isDisturbed(readable), false);
    equal((await reader.read()).value, 'abc');
    equal(isDisturbed(readable), true);
    reader.releaseLock();

    const cancelled = new ReadableStream();
    equal(isDisturbed(cancelled), false);
    await cancelled.cancel();
    equal(isDisturbed(cancelled), true);
});
