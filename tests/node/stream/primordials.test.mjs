// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('pipeline uses its own abort signal when the global constructor is replaced', async () => {
    const original = globalThis.AbortController;
    globalThis.AbortController = function () {
        throw new Error('modified global');
    };
    try {
        const { Readable, Writable } = await import('node:stream');
        const { pipeline } = await import('node:stream/promises');
        let output = '';
        await pipeline(
            Readable.from(['a', 'b']),
            new Writable({
                write(chunk, encoding, callback) {
                    output += chunk.toString();
                    callback();
                },
            }),
        );
        equal(output, 'ab');
    } finally {
        globalThis.AbortController = original;
    }
});

test('consumers and Web adapters ignore replaced decoder and stream methods', async () => {
    const replacements = [
        [TextDecoder.prototype, 'decode'],
        [Blob.prototype, 'arrayBuffer'],
        [ReadableStream.prototype, 'getReader'],
        [ReadableStreamDefaultReader.prototype, 'read'],
        [ReadableStreamDefaultReader.prototype, 'cancel'],
        [ReadableStreamDefaultReader.prototype, 'releaseLock'],
        [WritableStream.prototype, 'getWriter'],
        [WritableStreamDefaultWriter.prototype, 'write'],
        [WritableStreamDefaultWriter.prototype, 'close'],
        [WritableStreamDefaultWriter.prototype, 'releaseLock'],
    ];
    const originals = replacements.map(([target, key]) => target[key]);
    for (const [target, key] of replacements) {
        target[key] = () => {
            throw new Error('modified ' + key);
        };
    }
    try {
        const { Readable, Writable } = await import('node:stream');
        const { pipeline } = await import('node:stream/promises');
        const { text, arrayBuffer } = await import('node:stream/consumers');
        equal(
            await text(
                new ReadableStream({
                    start(c) {
                        c.enqueue(new Uint8Array([65]));
                        c.close();
                    },
                }),
            ),
            'A',
        );
        equal((await arrayBuffer(Readable.from(['abc']))).byteLength, 3);
        let output = '';
        const writable = Writable.fromWeb(
            new WritableStream({
                write(chunk) {
                    output += chunk.toString();
                },
            }),
        );
        await pipeline(Readable.from(['a', 'b']), writable);
        equal(output, 'ab');
        equal(
            await text(
                Readable.fromWeb(
                    new ReadableStream({
                        start(c) {
                            c.enqueue(new Uint8Array([66]));
                            c.close();
                        },
                    }),
                ),
            ),
            'B',
        );
    } finally {
        for (let index = 0; index < replacements.length; index++) {
            const [target, key] = replacements[index];
            target[key] = originals[index];
        }
    }
});
