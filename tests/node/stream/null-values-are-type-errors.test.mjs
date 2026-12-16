import { Readable, Writable } from 'node:stream';

import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function thrown(operation) {
    try {
        operation();
    } catch (error) {
        return error;
    }

    throw new Error('Expected an exception');
}

test('writing null to a stream throws a TypeError', () => {
    const writable = new Writable({
        write(_chunk, _encoding, callback) {
            callback();
        },
    });

    const error = thrown(() => writable.write(null));

    equal(error instanceof TypeError, true);
    equal(error.code, 'ERR_STREAM_NULL_VALUES');
});

test('Readable.from() errors with a TypeError for a null value', async () => {
    const readable = Readable.from(
        (async function* () {
            yield null;
        })(),
    );

    const error = await new Promise((resolve) => {
        readable.on('error', resolve);
        readable.resume();
    });

    equal(error instanceof TypeError, true);
    equal(error.code, 'ERR_STREAM_NULL_VALUES');
});

test('a null chunk rejects CompressionStream writes and reads with a TypeError', async () => {
    const stream = new CompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    const results = await Promise.allSettled([writer.write(null), reader.read()]);

    for (const result of results) {
        equal(result.status, 'rejected');
        equal(result.reason instanceof TypeError, true);
    }
});
