import zlib, { constants } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function errorOf(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected the callback to throw');
}

test('brotli sync and callback codecs round trip', async () => {
    const text = 'hello brotli '.repeat(100);
    const compressed = zlib.brotliCompressSync(text);

    assert(Buffer.isBuffer(compressed));
    assert(compressed.length < text.length);
    equal(zlib.brotliDecompressSync(compressed).toString(), text);
    equal(zlib.brotliCompressSync('hello').toString('hex'), '0b028068656c6c6f03');

    const fast = zlib.brotliCompressSync(text, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 1, [constants.BROTLI_PARAM_MODE]: 1 },
    });
    equal(zlib.brotliDecompressSync(fast).toString(), text);

    const decoded = await new Promise((resolve, reject) =>
        zlib.brotliDecompress(compressed, (error, value) =>
            error ? reject(error) : resolve(value),
        ),
    );
    equal(decoded.toString(), text);
});

test('brotli streams flush and finish', async () => {
    const encoder = zlib.createBrotliCompress();
    const decoder = zlib.createBrotliDecompress();

    assert(encoder instanceof zlib.BrotliCompress);
    equal(encoder._defaultFlushFlag, constants.BROTLI_OPERATION_PROCESS);
    equal(encoder._finishFlushFlag, constants.BROTLI_OPERATION_FINISH);
    equal(typeof encoder.params, 'function');

    const decoded = [];
    decoder.on('data', (chunk) => decoded.push(chunk));
    encoder.pipe(decoder);

    encoder.write('first ');
    await new Promise((resolve) => encoder.flush(resolve));
    encoder.end('second');
    await once(decoder, 'end');

    equal(Buffer.concat(decoded).toString(), 'first second');
});

test('brotli options are validated like Node', () => {
    const invalidKey = errorOf(() => zlib.brotliCompressSync('x', { params: { 9999: 1 } }));
    equal(invalidKey.code, 'ERR_BROTLI_INVALID_PARAM');
    equal(invalidKey.message, '9999 is not a valid Brotli parameter');

    const invalidValue = errorOf(() => zlib.brotliCompressSync('x', { params: { 1: 'x' } }));
    equal(invalidValue.code, 'ERR_INVALID_ARG_TYPE');

    assertThrows(() => zlib.createBrotliCompress({ flush: 4 }));
    zlib.brotliCompressSync('x', { params: { [constants.BROTLI_PARAM_QUALITY]: 99 } });

    equal(zlib.BROTLI_OPERATION_FINISH, undefined);
    equal(constants.BROTLI_DECODER_ERROR_FORMAT_PADDING_2, -15);
});

test('brotli decoder errors match Node', () => {
    const corrupt = errorOf(() => zlib.brotliDecompressSync(Buffer.from([0xff, 0xff, 0xff, 0xff])));
    equal(corrupt.message, 'Decompression failed');
    assert(corrupt.code.startsWith('ERR__ERROR_'));
    equal(corrupt.code, 'ERR__ERROR_FORMAT_PADDING_2');
    equal(corrupt.errno, -15);

    const compressed = zlib.brotliCompressSync('hello world '.repeat(20));
    const truncated = errorOf(() => zlib.brotliDecompressSync(compressed.subarray(0, 5)));
    equal(truncated.code, 'Z_BUF_ERROR');
    equal(truncated.errno, -5);
    equal(truncated.message, 'unexpected end of file');
});

test('rejectGarbageAfterEnd rejects trailing input', () => {
    const garbage = Buffer.from('junk');
    const cases = [
        [zlib.brotliCompressSync, zlib.brotliDecompressSync],
        [zlib.gzipSync, zlib.gunzipSync],
        [zlib.deflateSync, zlib.inflateSync],
        [zlib.deflateRawSync, zlib.inflateRawSync],
    ];

    for (const [compress, decompress] of cases) {
        const input = Buffer.concat([compress('payload'), garbage]);
        const padded = Buffer.concat([compress('payload'), Buffer.from([0])]);
        equal(decompress(padded).toString(), 'payload');

        const error = errorOf(() => decompress(input, { rejectGarbageAfterEnd: true }));
        assert(error instanceof TypeError);
        equal(error.code, 'ERR_TRAILING_JUNK_AFTER_STREAM_END');
        equal(error.message, 'Trailing junk found after the end of the compressed stream');
    }

    // Without the option, gunzip reads trailing bytes as another gzip member.
    const header = errorOf(() =>
        zlib.gunzipSync(Buffer.concat([zlib.gzipSync('payload'), garbage])),
    );
    equal(header.code, 'Z_DATA_ERROR');
    equal(header.message, 'incorrect header check');

    const invalid = errorOf(() =>
        zlib.gunzipSync(zlib.gzipSync('x'), { rejectGarbageAfterEnd: 1 }),
    );
    equal(invalid.code, 'ERR_INVALID_ARG_TYPE');
});

test('crc32 matches zlib', () => {
    equal(zlib.crc32('hello'), 907060870);
    equal(zlib.crc32('world', zlib.crc32('hello ')), 222957957);
    equal(zlib.crc32(Buffer.from('hello')), 907060870);
    equal(zlib.crc32(new Uint8Array(0)), 0);

    equal(errorOf(() => zlib.crc32(1)).code, 'ERR_INVALID_ARG_TYPE');
    equal(errorOf(() => zlib.crc32('x', -1)).code, 'ERR_OUT_OF_RANGE');
});
