import buffer, { Buffer } from 'node:buffer';
import { inspect, formatWithOptions } from 'node:util';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('Buffer uses the shared custom inspection symbol', () => {
    const bytes = Buffer.from([0, 127, 128, 255]);
    equal(Buffer.isBuffer(bytes), true);
    equal(bytes instanceof Buffer, true);
    equal(bytes instanceof Uint8Array, true);
    equal(bytes.toString('hex'), '007f80ff');
    equal(Buffer.prototype.inspect, Buffer.prototype[Symbol.for('nodejs.util.inspect.custom')]);
    equal(Buffer.prototype.inspect, Buffer.prototype[inspect.custom]);
    equal(bytes.inspect(), '<Buffer 00 7f 80 ff>');
    equal(inspect(bytes, { colors: false }), '<Buffer 00 7f 80 ff>');
    equal(inspect(Buffer.alloc(0), { colors: false }), '<Buffer >');
    equal(
        inspect({ data: Buffer.from('hello') }, { colors: false }),
        '{ data: <Buffer 68 65 6c 6c 6f> }',
    );
    equal(inspect([bytes], { colors: false }), '[ <Buffer 00 7f 80 ff> ]');
    equal(formatWithOptions({ colors: false }, 'Binary:', bytes), 'Binary: <Buffer 00 7f 80 ff>');
    equal(inspect(bytes.subarray(1, 3), { colors: false }), '<Buffer 7f 80>');
    equal(inspect(bytes, { colors: false, maxArrayLength: 1 }), '<Buffer 00 7f 80 ff>');
});

test('Buffer truncation follows buffer.INSPECT_MAX_BYTES', () => {
    const previous = buffer.INSPECT_MAX_BYTES;
    try {
        buffer.INSPECT_MAX_BYTES = 2;
        equal(Buffer.from([1, 2, 3]).inspect(), '<Buffer 01 02 ... 1 more byte>');
        equal(
            inspect(Buffer.from([1, 2, 3, 4]), { colors: false }),
            '<Buffer 01 02 ... 2 more bytes>',
        );
        buffer.INSPECT_MAX_BYTES = 0;
        equal(Buffer.from([1, 2, 3]).inspect(), '<Buffer  ... 3 more bytes>');
        equal(Buffer.alloc(0).inspect(), '<Buffer >');
        buffer.INSPECT_MAX_BYTES = 50;
        equal(Buffer.alloc(51).inspect(), '<Buffer' + ' 00'.repeat(50) + ' ... 1 more byte>');
    } finally {
        buffer.INSPECT_MAX_BYTES = previous;
    }
});

test('disabling custom inspection preserves typed array formatting', () => {
    const bytes = Buffer.from([0, 127, 128, 255]);
    const options = { colors: false, customInspect: false };
    equal(inspect(bytes, options), 'Buffer(4) [Uint8Array] [ 0, 127, 128, 255 ]');
    equal(inspect(Buffer.alloc(0), options), 'Buffer(0) [Uint8Array] []');
    equal(
        inspect(bytes, { ...options, maxArrayLength: 1 }),
        'Buffer(4) [Uint8Array] [ 0, ... 3 more items ]',
    );
    equal(inspect(new Uint8Array(bytes), options), 'Uint8Array(4) [ 0, 127, 128, 255 ]');
    equal(inspect(new Uint8Array(0), options), 'Uint8Array(0) []');
    equal(
        inspect(new Uint8Array([1, 2]), { ...options, maxArrayLength: 1 }),
        'Uint8Array(2) [ 1, ... 1 more item ]',
    );
});
