import web, * as namespace from 'node:stream/web';
import unprefixed from 'stream/web';
import stream from 'node:stream';
import zlib from 'node:zlib';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { test, assert, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

const exportNames = [
    'ReadableStream',
    'ReadableStreamTee',
    'ReadableStreamDefaultReader',
    'ReadableStreamBYOBReader',
    'ReadableStreamBYOBRequest',
    'ReadableByteStreamController',
    'ReadableStreamDefaultController',
    'TransformStream',
    'TransformStreamDefaultController',
    'WritableStream',
    'WritableStreamDefaultWriter',
    'WritableStreamDefaultController',
    'ByteLengthQueuingStrategy',
    'CountQueuingStrategy',
    'TextEncoderStream',
    'TextDecoderStream',
    'CompressionStream',
    'DecompressionStream',
];

function errorOf(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected the callback to throw');
}

async function collect(readable) {
    const chunks = [];
    for await (const chunk of readable) chunks.push(chunk);
    return Buffer.concat(chunks);
}

async function transform(pair, input) {
    const writer = pair.writable.getWriter();
    const output = collect(pair.readable);
    writer.write(input).catch(() => {});
    writer.close().catch(() => {});
    return output;
}

test('stream/web loads through every specifier and module system', () => {
    equal(require('stream/web'), web);
    equal(require('node:stream/web'), web);
    equal(unprefixed, web);
    equal(namespace.default, web);
    equal(stream.web, undefined);

    assertEquals(Object.keys(web), exportNames);
    for (const name of exportNames) {
        equal(namespace[name], web[name]);
        assertEquals(Object.getOwnPropertyDescriptor(web, name), {
            value: web[name],
            writable: true,
            enumerable: true,
            configurable: true,
        });
        if (name !== 'ReadableStreamTee') equal(web[name], globalThis[name], name);
    }
});

test('compression globals use Node descriptors and interface members', () => {
    for (const name of ['CompressionStream', 'DecompressionStream']) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        equal(descriptor.writable, true);
        equal(descriptor.enumerable, false);
        equal(descriptor.configurable, true);

        const Constructor = web[name];
        equal(Constructor.length, 1);
        assertEquals(Object.getOwnPropertyNames(Constructor.prototype), [
            'constructor',
            'readable',
            'writable',
        ]);
        equal(Object.getOwnPropertyDescriptor(Constructor.prototype, 'readable').enumerable, true);
        assertEquals(Object.getOwnPropertyDescriptor(Constructor.prototype, Symbol.toStringTag), {
            value: name,
            writable: false,
            enumerable: false,
            configurable: true,
        });
        equal(Object.prototype.toString.call(new Constructor('gzip')), `[object ${name}]`);
        assert(new Constructor('deflate').readable instanceof ReadableStream);
        assert(new Constructor('deflate').writable instanceof WritableStream);
    }

    const invalid = errorOf(() => new CompressionStream('zip'));
    equal(invalid.name, 'TypeError');
    equal(invalid.code, 'ERR_INVALID_ARG_VALUE');
    equal(
        invalid.message,
        "Failed to construct 'CompressionStream': 1st argument 'zip' is not a valid enum value " +
            'of type CompressionFormat.',
    );
});

test('compression streams interoperate with zlib in every format', async () => {
    const input = Buffer.from('compression stream '.repeat(50));
    const decoders = {
        deflate: zlib.inflateSync,
        'deflate-raw': zlib.inflateRawSync,
        gzip: zlib.gunzipSync,
        brotli: zlib.brotliDecompressSync,
    };
    const encoders = {
        deflate: zlib.deflateSync,
        'deflate-raw': zlib.deflateRawSync,
        gzip: zlib.gzipSync,
        brotli: zlib.brotliCompressSync,
    };

    for (const format of Object.keys(decoders)) {
        const compressed = await transform(new CompressionStream(format), new Uint8Array(input));
        equal(decoders[format](compressed).toString(), input.toString(), format);

        const decoded = await transform(new DecompressionStream(format), encoders[format](input));
        equal(decoded.toString(), input.toString(), format);
    }

    const fromBuffer = await transform(new CompressionStream('gzip'), input.buffer.slice(0));
    assert(fromBuffer.length > 0);
});

test('decompression errors match Node', async () => {
    const trailing = Buffer.concat([zlib.gzipSync('payload'), Buffer.from('junk')]);
    const junk = await transform(new DecompressionStream('gzip'), trailing).catch((e) => e);
    equal(junk.name, 'TypeError');
    equal(junk.code, 'ERR_TRAILING_JUNK_AFTER_STREAM_END');

    const corrupt = await transform(new DecompressionStream('gzip'), Buffer.from('nope')).catch(
        (e) => e,
    );
    equal(corrupt.name, 'TypeError');
    equal(corrupt.code, 'Z_DATA_ERROR');
    equal(corrupt.cause.message, 'incorrect header check');

    const brotli = await transform(new DecompressionStream('brotli'), Buffer.alloc(4, 0xff)).catch(
        (e) => e,
    );
    equal(brotli.name, 'TypeError');
    equal(brotli.code, 'ERR__ERROR_FORMAT_PADDING_2');

    const shared = new Uint8Array(new SharedArrayBuffer(4));
    const pair = new CompressionStream('gzip');
    const writer = pair.writable.getWriter();
    const rejected = await writer.write(shared).catch((e) => e);
    equal(rejected.code, 'ERR_INVALID_ARG_TYPE');
    const readFailure = await collect(pair.readable).catch((e) => e);
    equal(readFailure, rejected);
});

test('ReadableStreamTee validates arguments and clones on request', async () => {
    const { ReadableStreamTee } = web;
    equal(ReadableStreamTee.name, 'ReadableStreamTee');
    equal(ReadableStreamTee.length, 1);
    equal(errorOf(() => ReadableStreamTee({})).code, 'ERR_INVALID_ARG_TYPE');
    equal(errorOf(() => ReadableStreamTee(new ReadableStream(), 1)).code, 'ERR_INVALID_ARG_TYPE');

    for (const clone of [false, true]) {
        const chunk = { value: 1 };
        const source = new ReadableStream({
            start(controller) {
                controller.enqueue(chunk);
                controller.close();
            },
        });
        const branches = ReadableStreamTee(source, clone);
        equal(branches.length, 2);
        const [first, second] = await Promise.all(
            branches.map((branch) => branch.getReader().read()),
        );
        equal(first.value, chunk);
        equal(second.value === chunk, !clone);
        equal(second.value.value, 1);
    }
});
