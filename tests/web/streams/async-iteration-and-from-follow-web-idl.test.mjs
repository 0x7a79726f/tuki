// META: {"runtimes":["tuki","generic"]}
// Node 24 accepts primitive strings in ReadableStream.from(), which the Web IDL async_iterable type rejects.
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('async iterator prototype has the Web IDL shape', () => {
    const iterator = new ReadableStream().values();
    const prototype = Object.getPrototypeOf(iterator);
    const asyncIteratorPrototype = Object.getPrototypeOf(
        Object.getPrototypeOf(async function* () {}).prototype,
    );

    equal(Object.getPrototypeOf(prototype), asyncIteratorPrototype);
    assertEquals(Object.getOwnPropertyNames(prototype).sort(), ['next', 'return']);
    equal(prototype.next.length, 0);
    equal(prototype.return.length, 1);
    equal(Object.getOwnPropertyDescriptor(prototype, 'next').enumerable, true);
    equal(ReadableStream.prototype[Symbol.asyncIterator], ReadableStream.prototype.values);
});

test('breaking out of for await cancels unless preventCancel is set', async () => {
    const cancelled = [];

    function source(name) {
        return new ReadableStream({
            start(controller) {
                controller.enqueue(1);
                controller.enqueue(2);
            },
            cancel() {
                cancelled.push(name);
            },
        });
    }

    for await (const chunk of source('default')) {
        equal(chunk, 1);
        break;
    }

    const kept = source('kept');

    for await (const chunk of kept.values({ preventCancel: true })) {
        equal(chunk, 1);
        break;
    }

    assertEquals(cancelled, ['default']);
    equal(kept.locked, false);
    assertEquals(await kept.getReader().read(), { value: 2, done: false });
});

test('ReadableStream.from accepts iterables and rejects primitives', async () => {
    const chunks = [];

    for await (const chunk of ReadableStream.from([Promise.resolve('a'), 'b'])) {
        chunks.push(chunk);
    }

    assertEquals(chunks, ['a', 'b']);
    assertThrows(() => ReadableStream.from('ab'), TypeError);
    assertThrows(() => ReadableStream.from({}), TypeError);

    const reason = new Error('rejected');
    const reader = ReadableStream.from([Promise.reject(reason)]).getReader();

    equal(await assertRejects(reader.read()), reason);
});
