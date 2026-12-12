import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

const typedArrays = [
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    BigInt64Array,
    BigUint64Array,
];

if (typeof Float16Array === 'function') {
    typedArrays.push(Float16Array);
}

function assertDataCloneError(operation) {
    const error = assertThrows(operation, DOMException);

    equal(error.name, 'DataCloneError');
    equal(error.code, DOMException.DATA_CLONE_ERR);
}

describe('structuredClone buffers', () => {
    test('copies ArrayBuffer contents into an independent buffer', () => {
        const buffer = new Uint8Array([1, 2, 3]).buffer;
        const copy = structuredClone(buffer);

        assert(copy !== buffer);
        assert(copy instanceof ArrayBuffer);
        assertEquals([...new Uint8Array(copy)], [1, 2, 3]);

        new Uint8Array(copy)[0] = 9;
        equal(new Uint8Array(buffer)[0], 1);
        equal(structuredClone(new ArrayBuffer(0)).byteLength, 0);
    });

    test('keeps resizable buffers resizable', () => {
        const buffer = new ArrayBuffer(4, { maxByteLength: 16 });

        new Uint8Array(buffer).set([1, 2, 3, 4]);

        const copy = structuredClone(buffer);

        equal(copy.resizable, true);
        equal(copy.maxByteLength, 16);
        equal(copy.byteLength, 4);
        copy.resize(8);
        assertEquals([...new Uint8Array(copy)], [1, 2, 3, 4, 0, 0, 0, 0]);
        equal(buffer.byteLength, 4);
    });

    test('rejects detached buffers', () => {
        const buffer = new ArrayBuffer(8);

        buffer.transfer();
        assertDataCloneError(() => structuredClone(buffer));
    });

    test('copies every typed array type with its offset and length', () => {
        for (const TypedArray of typedArrays) {
            const size = TypedArray.BYTES_PER_ELEMENT;
            const buffer = new ArrayBuffer(size * 6);
            const view = new TypedArray(buffer, size, 3);

            view.fill(TypedArray.name.startsWith('Big') ? 7n : 7);

            const copy = structuredClone(view);

            equal(Object.getPrototypeOf(copy), TypedArray.prototype);
            equal(copy.byteOffset, size);
            equal(copy.length, 3);
            equal(copy.buffer.byteLength, size * 6);
            assert(copy.buffer !== buffer);
            assertEquals([...copy], [...view]);
        }
    });

    test('copies DataView offsets and lengths', () => {
        const buffer = new Uint8Array([0, 1, 2, 3, 4, 5]).buffer;
        const copy = structuredClone(new DataView(buffer, 2, 3));

        assert(copy instanceof DataView);
        equal(copy.byteOffset, 2);
        equal(copy.byteLength, 3);
        equal(copy.getUint8(0), 2);
    });

    test('shares one cloned buffer between views of the same buffer', () => {
        const buffer = new ArrayBuffer(8);
        const input = {
            bytes: new Uint8Array(buffer),
            words: new Uint16Array(buffer, 2, 2),
            view: new DataView(buffer),
            buffer,
        };
        const copy = structuredClone(input);

        equal(copy.bytes.buffer, copy.buffer);
        equal(copy.words.buffer, copy.buffer);
        equal(copy.view.buffer, copy.buffer);

        copy.words[0] = 0xffff;
        equal(copy.bytes[2], 0xff);
        equal(input.bytes[2], 0);
    });

    test('keeps length-tracking views', () => {
        const buffer = new ArrayBuffer(4, { maxByteLength: 16 });
        const copy = structuredClone({
            array: new Uint8Array(buffer, 1),
            view: new DataView(buffer, 2),
        });

        copy.array.buffer.resize(12);
        equal(copy.array.length, 11);
        equal(copy.view.byteLength, 10);
    });

    test('rejects out-of-bounds views', () => {
        const buffer = new ArrayBuffer(16, { maxByteLength: 32 });
        const array = new Uint8Array(buffer, 8);
        const view = new DataView(buffer, 8);

        buffer.resize(0);
        assertDataCloneError(() => structuredClone(array));
        assertDataCloneError(() => structuredClone(view));
    });

    test('rejects views of detached buffers', () => {
        const buffer = new ArrayBuffer(8);
        const view = new Uint8Array(buffer);

        buffer.transfer();
        assertDataCloneError(() => structuredClone(view));
    });

    test('shares SharedArrayBuffer memory', () => {
        const buffer = new SharedArrayBuffer(4);
        const copy = structuredClone({ buffer, view: new Int32Array(buffer) });

        assert(copy.buffer !== buffer);
        assert(copy.buffer instanceof SharedArrayBuffer);
        equal(copy.view.buffer, copy.buffer);

        Atomics.store(copy.view, 0, 42);
        equal(Atomics.load(new Int32Array(buffer), 0), 42);
    });

    test('shares growable SharedArrayBuffer memory and length', () => {
        const buffer = new SharedArrayBuffer(4, { maxByteLength: 64 });
        const copy = structuredClone(buffer);

        equal(copy.growable, true);
        equal(copy.maxByteLength, 64);
        copy.grow(16);
        equal(buffer.byteLength, 16);
        new Uint8Array(buffer)[15] = 5;
        equal(new Uint8Array(copy)[15], 5);
    });
});
