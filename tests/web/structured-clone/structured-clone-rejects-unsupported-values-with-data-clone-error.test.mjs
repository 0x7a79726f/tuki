import { describe, test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function assertDataCloneError(value) {
    const error = assertThrows(() => structuredClone(value), DOMException);

    equal(error.name, 'DataCloneError');
    equal(error.code, 25);
}

describe('structuredClone unsupported values', () => {
    test('rejects symbols and functions', () => {
        assertDataCloneError(Symbol('value'));
        assertDataCloneError(() => {});
        assertDataCloneError(class {});
        assertDataCloneError(async function () {});
        assertDataCloneError(Math.max);
    });

    test('rejects objects with internal slots that are not serializable', () => {
        const values = [
            new WeakMap(),
            new WeakSet(),
            new WeakRef({}),
            Promise.resolve(),
            new Proxy({}, {}),
            new Proxy([], {}),
            [].values(),
            new Map().entries(),
            (function* () {})(),
            new FinalizationRegistry(() => {}),
        ];

        for (const value of values) {
            assertDataCloneError(value);
        }
    });

    test('rejects module namespace objects', async () => {
        const namespace = await import('../../harness/assert.mjs');

        assertDataCloneError(namespace);
    });

    test('rejects unsupported values nested in a graph', () => {
        assertDataCloneError({ nested: [new Map([['key', Symbol('value')]])] });
        assertDataCloneError(new Set([() => {}]));

        const error = new Error('outer', { cause: Symbol('cause') });

        assertDataCloneError(error);
    });
});
