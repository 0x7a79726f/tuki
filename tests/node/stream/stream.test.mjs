import stream, { Readable, Writable, Transform, PassThrough, Duplex, promises } from 'node:stream';
import bare from 'stream';
import asyncStreams from 'node:stream/promises';
import { buffer, text, json, blob, arrayBuffer } from 'node:stream/consumers';
import { Buffer } from 'node:buffer';
import { test, assert, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

test('public module identities', () => {
    equal(stream, bare);
    equal(stream.Stream, stream);
    equal(stream.Readable, Readable);
    equal(stream.promises, asyncStreams);
    equal(promises, asyncStreams);
});

test('readable from, transform, writable pipeline with backpressure', async () => {
    const chunks = [];
    const source = Readable.from([Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]);
    const transform = new Transform({
        highWaterMark: 1,
        transform(chunk, encoding, callback) {
            callback(null, Buffer.from(chunk.toString().toUpperCase()));
        },
    });
    const sink = new Writable({
        highWaterMark: 1,
        write(chunk, encoding, callback) {
            chunks.push(chunk.toString());
            setTimeout(callback, 1);
        },
    });
    await promises.pipeline(source, transform, sink);
    equal(chunks.join(''), 'ABC');
    equal(source.readableEnded, true);
    equal(sink.writableFinished, true);
});

test('readable async iterator and consumers', async () => {
    equal(await text(Readable.from([Buffer.from([0xf0, 0x9f]), Buffer.from([0x98, 0x80])])), '😀');
    equal((await json(Readable.from(['{"x":', '1}']))).x, 1);
    equal((await buffer(Readable.from(['a', 'b']))).toString(), 'ab');
    equal((await arrayBuffer(Readable.from(['abc']))).byteLength, 3);
    equal(await (await blob(Readable.from(['abc']))).text(), 'abc');
});

test('finish and pipeline failures', async () => {
    const output = new PassThrough();
    const collecting = text(output);
    await promises.pipeline(Readable.from(['hello']), output);
    equal(await collecting, 'hello');
    await assertRejects(
        () =>
            promises.pipeline(
                Readable.from(['x']),
                new Writable({
                    write(chunk, encoding, callback) {
                        callback(new Error('marker'));
                    },
                }),
            ),
        { message: 'marker' },
    );
});

test('Web Stream adapters', async () => {
    const web = new ReadableStream({
        start(c) {
            c.enqueue(new Uint8Array([65]));
            c.close();
        },
    });
    equal(await text(Readable.fromWeb(web)), 'A');
    equal(await text(Readable.toWeb(Readable.from(['B']))), 'B');
    const seen = [];
    const sink = Writable.fromWeb(
        new WritableStream({
            write(chunk) {
                seen.push(chunk.toString());
            },
        }),
    );
    await promises.pipeline(Readable.from(['C']), sink);
    equal(seen.join(''), 'C');
});
