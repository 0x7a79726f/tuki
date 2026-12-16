import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';
import buffer, { Buffer } from 'node:buffer';
import vm from 'node:vm';

test('argument type errors describe the accepted types like Node', () => {
    assertThrows(() => Buffer.from(5), {
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The first argument must be of type string or an instance of Buffer, ArrayBuffer, ' +
            'or Array or an Array-like Object. Received type number (5)',
    });

    assertThrows(() => Buffer.compare(Buffer.alloc(1), 'a'), {
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The "buf2" argument must be an instance of Buffer or Uint8Array. ' +
            "Received type string ('a')",
    });

    assertThrows(() => Buffer.concat('a'), {
        code: 'ERR_INVALID_ARG_TYPE',
        message: 'The "list" argument must be an instance of Array. Received type string (\'a\')',
    });

    assertThrows(() => Buffer.alloc(4).write(1), {
        code: 'ERR_INVALID_ARG_TYPE',
        message: 'argument must be a string',
    });
});

test('numeric accessors check offsets and values against the buffer bounds', () => {
    const bytes = Buffer.alloc(4);

    assertThrows(() => bytes.readUInt32LE(1), {
        code: 'ERR_OUT_OF_RANGE',
        message: 'The value of "offset" is out of range. It must be >= 0 and <= 0. Received 1',
    });

    assertThrows(() => bytes.readInt8('1'), {
        code: 'ERR_INVALID_ARG_TYPE',
        message: 'The "offset" argument must be of type number. Received type string (\'1\')',
    });

    assertThrows(() => bytes.writeUInt16BE(0x10000), {
        code: 'ERR_OUT_OF_RANGE',
        message:
            'The value of "value" is out of range. It must be >= 0 and <= 65535. Received 65536',
    });

    assertThrows(() => Buffer.alloc(8).writeBigUInt64LE(2n ** 64n), {
        code: 'ERR_OUT_OF_RANGE',
        message:
            'The value of "value" is out of range. It must be >= 0n and < 2n ** 64n. ' +
            'Received 18_446_744_073_709_551_616n',
    });

    assertThrows(() => Buffer.alloc(3).swap16(), {
        code: 'ERR_INVALID_BUFFER_SIZE',
        message: 'Buffer size must be a multiple of 16-bits',
    });
});

test('allocation sizes are limited by buffer.constants.MAX_LENGTH', () => {
    equal(buffer.kMaxLength, buffer.constants.MAX_LENGTH);
    equal(buffer.kStringMaxLength, buffer.constants.MAX_STRING_LENGTH);

    for (const allocate of [Buffer.alloc, Buffer.allocUnsafe, Buffer.allocUnsafeSlow]) {
        assertThrows(() => allocate(buffer.kMaxLength + 1), { code: 'ERR_OUT_OF_RANGE' });
        assertThrows(() => allocate(-1), { code: 'ERR_OUT_OF_RANGE' });
        assertThrows(() => allocate('1'), { code: 'ERR_INVALID_ARG_TYPE' });
    }
});

test('ArrayBuffer views are bounds checked and share memory', () => {
    const memory = new ArrayBuffer(8);

    assertThrows(() => Buffer.from(memory, 9), {
        code: 'ERR_BUFFER_OUT_OF_BOUNDS',
        message: '"offset" is outside of buffer bounds',
    });

    assertThrows(() => Buffer.from(memory, 4, 5), {
        code: 'ERR_BUFFER_OUT_OF_BOUNDS',
        message: '"length" is outside of buffer bounds',
    });

    const view = Buffer.from(memory, 2, 4);

    view[0] = 7;
    equal(new Uint8Array(memory)[2], 7);
    equal(Buffer.from(new SharedArrayBuffer(4)).buffer.constructor, SharedArrayBuffer);
});

test('encodings are validated with ERR_UNKNOWN_ENCODING', () => {
    const bytes = Buffer.from('abc');

    assertThrows(() => bytes.toString('nope'), {
        code: 'ERR_UNKNOWN_ENCODING',
        message: 'Unknown encoding: nope',
    });

    assertThrows(() => bytes.toString(''), { code: 'ERR_UNKNOWN_ENCODING' });
    assertThrows(() => Buffer.from('a', 'nope'), { code: 'ERR_UNKNOWN_ENCODING' });
    assertThrows(() => bytes.fill('zz', 'hex'), { code: 'ERR_INVALID_ARG_VALUE' });

    equal(bytes.toString('UTF-8'), 'abc');
    equal(Buffer.isEncoding('UCS-2'), true);
    equal(Buffer.isEncoding(''), false);
});

test('INSPECT_MAX_BYTES validates assignments on the CommonJS export', () => {
    const original = buffer.INSPECT_MAX_BYTES;

    assertThrows(
        () => {
            buffer.INSPECT_MAX_BYTES = 'all';
        },
        { code: 'ERR_INVALID_ARG_TYPE' },
    );

    try {
        buffer.INSPECT_MAX_BYTES = 2;
        equal(Buffer.from('abc').inspect(), '<Buffer 61 62 ... 1 more byte>');
    } finally {
        buffer.INSPECT_MAX_BYTES = original;
    }
});

test('Buffer() warns once when called outside node_modules', async () => {
    const warnings = [];
    const listener = (warning) => warnings.push(warning);

    process.on('warning', listener);

    try {
        vm.runInNewContext('new Buffer(1)', { Buffer }, { filename: '/app/node_modules/x.js' });
        vm.runInNewContext('new Buffer(1)', { Buffer }, { filename: '/app/main.js' });
        vm.runInNewContext('new Buffer(1)', { Buffer }, { filename: '/app/main.js' });

        // process.emitWarning() emits its event on a later tick.
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        process.off('warning', listener);
    }

    equal(warnings.length, 1);
    equal(warnings[0].code, 'DEP0005');
    equal(warnings[0].name, 'DeprecationWarning');
});
