import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function assertDataCloneError(operation) {
    const error = assertThrows(operation, DOMException);

    equal(error.name, 'DataCloneError');
}

describe('structuredClone transfer', () => {
    test('moves the contents and detaches the original buffer', () => {
        const buffer = new Uint8Array([1, 2, 3]).buffer;
        const copy = structuredClone(buffer, { transfer: [buffer] });

        equal(buffer.detached, true);
        equal(buffer.byteLength, 0);
        assertEquals([...new Uint8Array(copy)], [1, 2, 3]);
    });

    test('points cloned views at the transferred buffer', () => {
        const buffer = new ArrayBuffer(8);
        const input = { buffer, view: new Uint16Array(buffer, 2, 2), data: new DataView(buffer) };
        const copy = structuredClone(input, { transfer: [buffer] });

        equal(copy.view.buffer, copy.buffer);
        equal(copy.data.buffer, copy.buffer);
        equal(input.view.length, 0);
        equal(copy.view.length, 2);
    });

    test('transfers buffers that the value does not contain', () => {
        const buffer = new ArrayBuffer(4);
        const copy = structuredClone({ value: 1 }, { transfer: [buffer] });

        equal(copy.value, 1);
        equal(buffer.detached, true);
    });

    test('keeps resizable buffers resizable', () => {
        const buffer = new ArrayBuffer(4, { maxByteLength: 16 });
        const view = new Uint8Array(buffer);
        const copy = structuredClone(view, { transfer: [buffer] });

        equal(buffer.byteLength, 0);
        equal(copy.buffer.resizable, true);
        equal(copy.buffer.maxByteLength, 16);
        copy.buffer.resize(12);
        equal(copy.length, 12);
    });

    test('accepts any iterable transfer list', () => {
        const buffer = new ArrayBuffer(4);

        structuredClone(null, { transfer: new Set([buffer]) });
        equal(buffer.detached, true);
    });

    test('treats null and undefined options as an empty transfer list', () => {
        const buffer = new ArrayBuffer(4);

        structuredClone(buffer, undefined);
        structuredClone(buffer, null);
        structuredClone(buffer, {});
        structuredClone(buffer, { transfer: undefined });
        equal(buffer.byteLength, 4);
    });

    test('rejects transfer lists that are not sequences of objects', () => {
        assertThrows(() => structuredClone(1, 'options'), TypeError);
        assertThrows(() => structuredClone(1, { transfer: 1 }), TypeError);
        assertThrows(() => structuredClone(1, { transfer: [1] }), TypeError);
        assertThrows(() => structuredClone(1, { transfer: {} }), TypeError);
    });

    test('rejects objects that cannot be transferred', () => {
        assertDataCloneError(() => structuredClone(1, { transfer: [{}] }));
        assertDataCloneError(() => structuredClone(1, { transfer: [new Uint8Array(1)] }));
        assertDataCloneError(() => structuredClone(1, { transfer: [new SharedArrayBuffer(1)] }));
    });

    test('rejects a buffer listed twice without detaching it', () => {
        const buffer = new ArrayBuffer(4);

        assertDataCloneError(() => structuredClone(buffer, { transfer: [buffer, buffer] }));
        equal(buffer.byteLength, 4);
    });

    test('rejects detached buffers', () => {
        const buffer = new ArrayBuffer(4);

        structuredClone(undefined, { transfer: [buffer] });
        assertDataCloneError(() => structuredClone(undefined, { transfer: [buffer] }));
        assertDataCloneError(() => structuredClone(buffer, { transfer: [buffer] }));
    });

    test('detaches nothing when serialization fails', () => {
        const buffer = new ArrayBuffer(4);

        assertDataCloneError(() =>
            structuredClone({ buffer, symbol: Symbol('no') }, { transfer: [buffer] }),
        );
        equal(buffer.byteLength, 4);

        const failure = new Error('getter');

        assertThrows(
            () =>
                structuredClone(
                    {
                        get value() {
                            throw failure;
                        },
                    },
                    { transfer: [buffer] },
                ),
            Error,
        );
        equal(buffer.byteLength, 4);
    });

    test('converts options before serializing the value', () => {
        const events = [];
        const value = {
            get property() {
                events.push('value');

                return 1;
            },
        };
        const options = {
            get transfer() {
                events.push('transfer');

                return [];
            },
        };

        structuredClone(value, options);
        assertEquals(events, ['transfer', 'value']);
    });

    test('transfers several buffers into one graph', () => {
        const first = new Uint8Array([1]).buffer;
        const second = new Uint8Array([2]).buffer;
        const copy = structuredClone([second, first, second], { transfer: [first, second] });

        equal(copy[0], copy[2]);
        equal(new Uint8Array(copy[0])[0], 2);
        equal(new Uint8Array(copy[1])[0], 1);
        assert(first.detached && second.detached);
    });
});
