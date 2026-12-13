import ffi, { dlopen } from 'node:ffi';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('./libnative.dylib', import.meta.url));

const { lib, functions: native } = dlopen(path, {
    add: {
        arguments: ['i32', 'i32'],
        return: 'i32',
    },
    multiply: {
        arguments: ['f64', 'f64'],
        return: 'f64',
    },
    square: {
        arguments: ['u64'],
        return: 'u64',
    },
    greet: {
        arguments: [],
        return: 'pointer',
    },
    string_length: {
        arguments: ['pointer'],
        return: 'u64',
    },
    increment_buffer: {
        arguments: ['pointer', 'u32'],
        return: 'void',
    },
    write_integer: {
        arguments: ['pointer', 'i32'],
        return: 'void',
    },
    echo_pointer: {
        arguments: ['pointer'],
        return: 'pointer',
    },
});

function test(name, fn) {
    const start = performance.now();
    fn();
    const end = performance.now() - start;
    console.log(`PASS: ${name} (${end.toFixed(2)}ms)`);
}

try {
    test('Integer arithmetic', () => {
        assert.equal(native.add(20, 22), 42);
        assert.equal(native.add(-10, 5), -5);
    });

    test('Floating-point arithmetic', () => {
        assert.equal(native.multiply(2.5, 4.5), 11.25);
    });

    test('64-bit integer precision', () => {
        assert.equal(native.square(1000000000n), 1000000000000000000n);
    });

    test('Native string return', () => {
        const ptr = native.greet();

        assert.equal(typeof ptr, 'bigint');
        assert.equal(ffi.toString(ptr), 'Hello from C!');
    });

    test('String argument', () => {
        assert.equal(native.string_length('Tuki'), 4n);

        // UTF-8 byte length, not JS string length.
        assert.equal(native.string_length('你好'), 6n);
    });

    test('In-place buffer mutation', () => {
        const bytes = new Uint8Array([1, 2, 3, 4]);

        native.increment_buffer(bytes, bytes.length);

        assert.deepEqual([...bytes], [2, 3, 4, 5]);
    });

    test('Raw pointer mutation', () => {
        const values = new Int32Array(1);
        const ptr = ffi.getRawPointer(values);

        native.write_integer(ptr, 123456);

        assert.equal(values[0], 123456);
        assert.equal(ffi.getInt32(ptr, 0), 123456);
    });

    test('Pointer identity', () => {
        const bytes = new Uint8Array(16);
        const ptr = ffi.getRawPointer(bytes);

        assert.equal(native.echo_pointer(bytes), ptr);
        assert.equal(native.echo_pointer(ptr), ptr);
    });

    test('Typed array offset', () => {
        const bytes = new Uint8Array([1, 2, 3, 4]);

        native.increment_buffer(bytes.subarray(1, 3), 2);

        assert.deepEqual([...bytes], [1, 3, 4, 4]);
    });

    test('Null pointer', () => {
        assert.equal(native.echo_pointer(0n), 0n);
    });

    test('Invalid arguments', () => {
        assert.throws(() => native.add(1.5, 2));
        assert.throws(() => native.add(1));
        assert.throws(() => native.square(-1n));
    });
} finally {
    lib.close();
}

test('Library closure', () => {
    assert.throws(() => native.add(1, 2));
});

console.log('\nAll FFI tests passed.');
