// META: {"runtimes":["tuki"]}
// Node 24 differs from the HTML and Web IDL specifications in these cases.
import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('structuredClone where Node differs', () => {
    test('is a global operation that requires one argument', () => {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone');

        equal(typeof descriptor.value, 'function');
        equal(descriptor.writable, true);
        equal(descriptor.enumerable, false);
        equal(descriptor.configurable, true);
        equal(structuredClone.name, 'structuredClone');
        equal(structuredClone.length, 1);
        assertThrows(() => structuredClone(), TypeError);
        assertThrows(() => new structuredClone(1), TypeError);
    });

    test('reads error names through the prototype chain', () => {
        const reads = [];
        const error = new Error('message');

        Object.defineProperty(error, 'name', {
            get() {
                reads.push('name');

                return 'TypeError';
            },
        });

        const copy = structuredClone(error);

        assertEquals(reads, ['name']);
        assert(copy instanceof TypeError);
    });

    test('rejects a buffer that a getter detaches during serialization', () => {
        const buffer = new ArrayBuffer(4);
        const input = {
            get detach() {
                buffer.transfer();

                return 1;
            },
        };

        const error = assertThrows(
            () => structuredClone(input, { transfer: [buffer] }),
            DOMException,
        );

        equal(error.name, 'DataCloneError');
    });
});
