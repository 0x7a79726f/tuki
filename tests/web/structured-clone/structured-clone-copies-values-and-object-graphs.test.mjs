import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('structuredClone values', () => {
    test('returns primitives unchanged', () => {
        const values = [
            undefined,
            null,
            true,
            false,
            0,
            -0,
            NaN,
            Infinity,
            2 ** 31,
            -(2 ** 53),
            0.1,
            '',
            'text',
            'café',
            '😀',
            '\ud800 lone surrogate',
            0n,
            -(2n ** 100n),
            2n ** 64n + 1n,
        ];

        for (const value of values) {
            assert(Object.is(structuredClone(value), value), `${String(value)} changed`);
        }
    });

    test('creates new primitive wrapper objects', () => {
        const wrappers = [new Boolean(false), new Number(-0), new String('ab'), Object(7n)];

        for (const wrapper of wrappers) {
            const copy = structuredClone(wrapper);

            assert(copy !== wrapper);
            equal(Object.getPrototypeOf(copy), Object.getPrototypeOf(wrapper));
            assert(Object.is(copy.valueOf(), wrapper.valueOf()));
        }

        const string = new String('ab');

        string.extra = 1;
        equal(structuredClone(string).extra, undefined);
    });

    test('copies dates and regular expressions without their other properties', () => {
        const date = new Date(1234567890);
        const invalid = new Date(NaN);
        const regexp = /a.b/gimsuy;

        regexp.lastIndex = 3;
        regexp.extra = true;

        equal(structuredClone(date).getTime(), 1234567890);
        assert(Number.isNaN(structuredClone(invalid).getTime()));

        const copy = structuredClone(regexp);

        assert(copy instanceof RegExp);
        equal(copy.source, 'a.b');
        equal(copy.flags, regexp.flags);
        equal(copy.lastIndex, 0);
        equal(copy.extra, undefined);
    });

    test('copies own enumerable string-keyed properties of ordinary objects', () => {
        class Point {
            constructor() {
                this.x = 1;
            }

            get y() {
                return 2;
            }
        }

        const input = new Point();
        const symbol = Symbol('hidden');

        input[symbol] = 'symbol';
        Object.defineProperty(input, 'hidden', { value: 3, enumerable: false });
        Object.defineProperty(input, 'computed', { get: () => 4, enumerable: true });

        const copy = structuredClone(input);

        equal(Object.getPrototypeOf(copy), Object.prototype);
        assertEquals(Object.keys(copy), ['x', 'computed']);
        equal(copy.computed, 4);
        equal(Object.getOwnPropertyDescriptor(copy, 'computed').value, 4);
        equal(copy[symbol], undefined);
        equal(copy.hidden, undefined);
        equal(copy.y, undefined);
    });

    test('keeps array length, holes, and extra properties', () => {
        const input = [1, , 3];

        input.length = 5;
        input.name = 'list';

        const copy = structuredClone(input);

        assert(Array.isArray(copy));
        equal(copy.length, 5);
        assert(!(1 in copy));
        equal(copy[2], 3);
        equal(copy.name, 'list');
        assertEquals(Object.keys(copy), ['0', '2', 'name']);

        const sparse = [];

        sparse[2 ** 32 - 2] = 'last';
        equal(structuredClone(sparse).length, 2 ** 32 - 1);
    });

    test('preserves cycles and shared references inside the clone', () => {
        const shared = { name: 'shared' };
        const input = { left: shared, right: shared, list: [shared] };

        input.self = input;
        input.list.push(input.list);

        const copy = structuredClone(input);

        assert(copy !== input);
        equal(copy.self, copy);
        equal(copy.left, copy.right);
        equal(copy.list[0], copy.left);
        equal(copy.list[1], copy.list);
        assert(copy.left !== shared);
    });

    test('copies map and set entries in insertion order', () => {
        const key = { key: true };
        const map = new Map([
            [key, 'object key'],
            ['b', key],
            [NaN, -0],
        ]);
        const set = new Set([3, key, 'x']);

        map.set(map, set);
        set.add(set);

        const mapCopy = structuredClone(map);
        const keys = [...mapCopy.keys()];

        equal(mapCopy.size, 4);
        equal(mapCopy.get(keys[0]), 'object key');
        equal(mapCopy.get('b'), keys[0]);
        assert(Object.is(mapCopy.get(NaN), -0));
        equal(keys[3], mapCopy);

        const setCopy = mapCopy.get(mapCopy);
        const values = [...setCopy];

        assertEquals(values.slice(0, 1), [3]);
        equal(values[1], keys[0]);
        equal(values[2], 'x');
        equal(values[3], setCopy);
    });

    test('copies Object.prototype as an ordinary object', () => {
        const copy = structuredClone(Object.prototype);

        assert(copy !== Object.prototype);

        const prototype = { some: 'prototype' };

        Object.setPrototypeOf(copy, prototype);
        equal(Object.getPrototypeOf(copy), prototype);
    });

    test('clones deeply nested values', () => {
        let input = [];
        const root = input;

        for (let depth = 0; depth < 1000; depth++) {
            const next = [];

            input.push(next);
            input = next;
        }

        let copy = structuredClone(root);
        let depth = 0;

        while (copy.length > 0) {
            copy = copy[0];
            depth++;
        }

        equal(depth, 1000);
    });
});
