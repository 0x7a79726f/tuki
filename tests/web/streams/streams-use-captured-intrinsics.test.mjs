// META: {"runtimes":["tuki"]}
import { test, assertEquals, assertStrictEquals as equal } from '../../harness/mod.mjs';

// Captured before the test replaces them.
const { defineProperty, getOwnPropertyDescriptor } = Object;

function poison() {
    throw new Error('A replaced intrinsic was used');
}

function replaceAll(replacements) {
    const restores = [];

    // Indexed access, because the replacements include the array iterator.
    for (let index = 0; index < replacements.length; index++) {
        const target = replacements[index][0];
        const key = replacements[index][1];
        const descriptor = getOwnPropertyDescriptor(target, key);

        defineProperty(target, key, { value: poison, writable: true, configurable: true });
        restores[restores.length] = () => defineProperty(target, key, descriptor);
    }

    return () => {
        for (let index = 0; index < restores.length; index++) {
            restores[index]();
        }
    };
}

test('streams load and run with replaced intrinsics and stream methods', async () => {
    // The stream algorithms load on first use, after this point. Promise.prototype.then
    // stays, because resolving a promise with a promise reads it as the standard requires.
    const restore = replaceAll([
        [Promise.prototype, 'catch'],
        [Promise, 'resolve'],
        [Promise, 'reject'],
        [Promise, 'all'],
        [Array.prototype, 'push'],
        [Array.prototype, 'shift'],
        [Array.prototype, 'slice'],
        [Array.prototype, Symbol.iterator],
        [Function.prototype, 'call'],
        [Function.prototype, 'apply'],
        [Reflect, 'apply'],
        [Object, 'defineProperty'],
        [ArrayBuffer.prototype, 'transfer'],
        [ArrayBuffer.prototype, 'slice'],
        [Object.getPrototypeOf(Uint8Array.prototype), 'set'],
        [Object.getPrototypeOf(Uint8Array.prototype), 'subarray'],
        [globalThis, 'queueMicrotask'],
        [ReadableStream.prototype, 'getReader'],
        [ReadableStream.prototype, 'pipeTo'],
        [ReadableStreamDefaultReader.prototype, 'read'],
        [WritableStream.prototype, 'getWriter'],
        [WritableStreamDefaultWriter.prototype, 'write'],
    ]);
    const chunks = [];
    let piped;
    let bytes;

    try {
        const source = new ReadableStream({
            start(controller) {
                controller.enqueue('a');
                controller.enqueue('b');
                controller.close();
            },
        });
        const upper = new TransformStream({
            transform(chunk, controller) {
                controller.enqueue(chunk.toUpperCase());
            },
        });

        piped = source.pipeThrough(upper);

        for await (const chunk of piped) {
            chunks[chunks.length] = chunk;
        }

        const byteStream = new ReadableStream({
            type: 'bytes',
            start(controller) {
                const chunk = new Uint8Array(3);

                chunk[0] = 1;
                chunk[1] = 2;
                chunk[2] = 3;
                controller.enqueue(chunk);
                controller.close();
            },
        });
        const reader = new ReadableStreamBYOBReader(byteStream);

        bytes = (await reader.read(new Uint8Array(4))).value;
    } finally {
        restore();
    }

    equal(piped.locked, false);
    assertEquals(Array.from(bytes), [1, 2, 3]);
    assertEquals(chunks, ['A', 'B']);
});
