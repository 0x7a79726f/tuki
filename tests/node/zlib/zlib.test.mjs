import zlib, { createDeflateRaw, createInflateRaw, constants } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('zlib sync and callback codecs round trip binary views', async () => {
    equal(createRequire(import.meta.url)('zlib'), zlib);
    const bytes = Buffer.from([99, 0, 127, 128, 255, 99]).subarray(1, 5);
    for (const [compress, decompress] of [
        [zlib.deflateSync, zlib.inflateSync],
        [zlib.deflateRawSync, zlib.inflateRawSync],
        [zlib.gzipSync, zlib.gunzipSync],
        [zlib.gzipSync, zlib.unzipSync],
        [zlib.deflateSync, zlib.unzipSync],
    ]) {
        const result = decompress(compress(bytes));
        assert(Buffer.isBuffer(result));
        equal(result.toString('hex'), '007f80ff');
    }
    const compressed = await new Promise((resolve, reject) =>
        zlib.gzip(bytes, (err, value) => (err ? reject(err) : resolve(value))),
    );
    const decoded = await new Promise((resolve, reject) =>
        zlib.gunzip(compressed, (err, value) => (err ? reject(err) : resolve(value))),
    );
    equal(decoded.toString('hex'), '007f80ff');
    assertThrows(() => zlib.inflateSync(Buffer.from('invalid')));
    assertThrows(() =>
        zlib.inflateSync(zlib.deflateSync(Buffer.alloc(2048)), { maxOutputLength: 64 }),
    );
});

test('persistent raw compression, fragment flushes and reset', async () => {
    const deflate = createDeflateRaw();
    const inflate = createInflateRaw();
    let encoded = [],
        decoded = [];
    deflate.on('data', (value) => encoded.push(value));
    inflate.on('data', (value) => decoded.push(value));
    try {
        for (const reset of [false, false, true, false]) {
            if (reset) {
                deflate.reset();
                inflate.reset();
            }
            const input = Buffer.from('Tuki compression '.repeat(65536));
            deflate.write(input.subarray(0, 123));
            deflate.write(input.subarray(123));
            await new Promise((resolve) => deflate.flush(constants.Z_SYNC_FLUSH, resolve));
            const data = Buffer.concat(encoded);
            encoded = [];
            equal(data.subarray(-4).toString('hex'), '0000ffff');
            // The WebSocket wire removes this trailer; the receiver restores it.
            inflate.write(data.subarray(0, -4));
            inflate.write(Buffer.from([0, 0, 255, 255]));
            await new Promise((resolve) => inflate.flush(resolve));
            assert(Buffer.concat(decoded).equals(input));
            decoded = [];
        }
    } finally {
        deflate.close();
        inflate.close();
    }
});

test('gzip streams finish and Unzip handles split headers', async () => {
    const gzip = zlib.createGzip();
    const unzip = zlib.createUnzip();
    const parts = [];
    gzip.on('data', (chunk) => parts.push(chunk));
    const end = once(gzip, 'end');
    gzip.end('hello');
    await end;
    const compressed = Buffer.concat(parts);
    const output = [];
    unzip.on('data', (chunk) => output.push(chunk));
    const done = once(unzip, 'end');
    unzip.write(compressed.subarray(0, 1));
    unzip.end(compressed.subarray(1));
    await done;
    equal(Buffer.concat(output).toString(), 'hello');
});
