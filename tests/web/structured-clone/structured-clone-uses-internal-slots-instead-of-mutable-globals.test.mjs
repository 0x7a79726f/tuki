// META: {"runtimes":["tuki"]}
import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

// Captured because a test replaces Object.defineProperty.
const { defineProperty, getOwnPropertyDescriptor } = Object;

function replace(target, key, value) {
    const descriptor = getOwnPropertyDescriptor(target, key);

    defineProperty(target, key, { value, writable: true, configurable: true });

    return () => defineProperty(target, key, descriptor);
}

describe('structuredClone intrinsic safety', () => {
    test('copies QuotaExceededError quota and requested values', () => {
        const copy = structuredClone(new QuotaExceededError('full', { quota: 5, requested: 9 }));

        assert(copy instanceof QuotaExceededError);
        equal(copy.name, 'QuotaExceededError');
        equal(copy.message, 'full');
        equal(copy.quota, 5);
        equal(copy.requested, 9);

        const empty = structuredClone(new QuotaExceededError());

        equal(empty.quota, null);
        equal(empty.requested, null);
    });

    test('reads DOMException fields without calling replaced getters', () => {
        const restore = [
            replace(DOMException.prototype, 'name', 'replaced'),
            replace(DOMException.prototype, 'message', 'replaced'),
        ];

        try {
            const copy = structuredClone(new DOMException('kept', 'AbortError'));

            restore.forEach((undo) => undo());
            equal(copy.name, 'AbortError');
            equal(copy.message, 'kept');
        } finally {
            restore.forEach((undo) => undo());
        }
    });

    test('creates DOMException instances after the globals are removed', () => {
        const exception = new DOMException('detached global', 'DataError');
        const DOMExceptionInterface = globalThis.DOMException;

        delete globalThis.DOMException;

        try {
            const copy = structuredClone(exception);

            equal(Object.getPrototypeOf(copy), DOMExceptionInterface.prototype);

            const error = assertThrows(() => structuredClone(Symbol()), DOMExceptionInterface);

            equal(error.name, 'DataCloneError');
        } finally {
            globalThis.DOMException = DOMExceptionInterface;
        }
    });

    test('does not use replaceable prototype methods or constructors', () => {
        const input = {
            map: new Map([['a', 1]]),
            set: new Set(['b']),
            list: [1, 2],
            pattern: /x/g,
            bytes: new Uint8Array([3]),
        };
        const restore = [
            replace(Map.prototype, 'set', () => {
                throw new Error('Map.prototype.set');
            }),
            replace(Set.prototype, 'add', () => {
                throw new Error('Set.prototype.add');
            }),
            replace(Map.prototype, Symbol.iterator, () => {
                throw new Error('Map iterator');
            }),
            replace(Array.prototype, Symbol.iterator, () => {
                throw new Error('Array iterator');
            }),
            replace(Object, 'defineProperty', () => {
                throw new Error('Object.defineProperty');
            }),
            replace(globalThis, 'ArrayBuffer', function FakeArrayBuffer() {}),
            replace(globalThis, 'Map', function FakeMap() {}),
            replace(globalThis, 'RegExp', function FakeRegExp() {}),
            replace(globalThis, 'Uint8Array', function FakeUint8Array() {}),
        ];

        let copy;

        try {
            copy = structuredClone(input);
        } finally {
            restore.forEach((undo) => undo());
        }

        equal(copy.map.get('a'), 1);
        assert(copy.set.has('b'));
        assertEquals(copy.list, [1, 2]);
        equal(copy.pattern.flags, 'g');
        equal(copy.bytes[0], 3);
    });

    test('defines cloned properties instead of calling setters', () => {
        Object.defineProperty(Object.prototype, 'trap', {
            set() {
                throw new Error('setter called');
            },
            configurable: true,
        });

        try {
            const copy = structuredClone({ trap: 1 });

            equal(Object.getOwnPropertyDescriptor(copy, 'trap').value, 1);
        } finally {
            delete Object.prototype.trap;
        }
    });
});
