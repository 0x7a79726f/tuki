import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('structuredClone property access', () => {
    test('reads properties in property order and records each value once', () => {
        const reads = [];
        const input = {
            get b() {
                reads.push('b');

                return 'second';
            },
            1: 'index',
            get a() {
                reads.push('a');

                return 'third';
            },
        };

        const copy = structuredClone(input);

        assertEquals(reads, ['b', 'a']);
        assertEquals(Object.keys(copy), ['1', 'b', 'a']);
    });

    test('takes the key list before reading values', () => {
        const input = {
            first: 1,
            get second() {
                delete this.third;
                this.added = true;

                return 2;
            },
            third: 3,
        };

        const copy = structuredClone(input);

        assertEquals(Object.keys(copy), ['first', 'second']);
        equal(copy.added, undefined);
    });

    test('serializes values that getters replace with the replacement', () => {
        const nested = { value: 1 };
        const input = {
            get nested() {
                nested.value = 2;

                return nested;
            },
        };

        equal(structuredClone(input).nested.value, 2);
    });

    test('copies map and set entries before serializing them', () => {
        const map = new Map();

        map.set('a', {
            get value() {
                map.set('late', true);

                return 1;
            },
        });

        const copy = structuredClone(map);

        equal(copy.size, 1);
        equal(copy.get('a').value, 1);
        equal(map.size, 2);
    });

    test('propagates exceptions from getters', () => {
        const failure = new Error('getter failed');
        const input = {
            get value() {
                throw failure;
            },
        };

        let caught;

        try {
            structuredClone(input);
        } catch (error) {
            caught = error;
        }

        equal(caught, failure);
    });

    test('propagates exceptions from error message conversion', () => {
        const error = new Error();

        error.message = {
            toString() {
                throw new RangeError('message failed');
            },
        };

        assertThrows(() => structuredClone(error), RangeError);
    });
});
