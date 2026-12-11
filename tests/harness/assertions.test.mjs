// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertEquals,
    assertStrictEquals,
    assertThrows,
    assertRejects,
    AssertionError,
} from './mod.mjs';

const order = [];
beforeEach(() => {
    order.push('outer before');
});
afterEach(() => {
    order.push('outer after');
});

describe('assertions', () => {
    beforeEach(() => {
        order.push('inner before');
    });
    afterEach(() => {
        order.push('inner after');
    });

    test('Object.is, identity, and diagnostics', () => {
        assertStrictEquals(NaN, NaN);
        assertThrows(() => assertStrictEquals(0, -0), AssertionError);
        assertThrows(() => assertStrictEquals({}, {}), AssertionError);
        assertThrows(() => assert(false, 'diagnostic marker'), {
            name: 'AssertionError',
            message: 'diagnostic marker',
        });
        assertThrows(() => assertThrows(() => {}), AssertionError);
    });

    test('structural equality includes symbols, holes, cycles, and sharing', () => {
        const symbol = Symbol('key');

        const first = { [symbol]: [1, , 3], child: {} };

        const second = { [symbol]: [1, , 3], child: {} };
        first.self = first;
        second.self = second;
        assertEquals(first, second);
        assertThrows(() => assertEquals([undefined], [,]), AssertionError);
        assertThrows(() => assertEquals({ value: undefined }, {}), AssertionError);
        assertThrows(() => assertEquals(Object.create(null), {}), AssertionError);

        const shared = {};
        assertThrows(() => assertEquals([shared, shared], [{}, {}]), AssertionError);
        assertThrows(
            () => assertEquals({ first: shared, second: {} }, { first: shared, second: shared }),
            AssertionError,
        );
    });

    test('accessors are compared without invocation', () => {
        const get = () => {
            throw new Error('getter must not run');
        };

        const first = Object.defineProperty({}, 'value', { get, enumerable: true });

        const second = Object.defineProperty({}, 'value', { get, enumerable: true });
        assertEquals(first, second);
        assertThrows(() => assertEquals(first, { value: 1 }), AssertionError);
    });

    test('binary comparisons use visible ranges and byte contents', () => {
        const bytes = new Uint8Array([0, 1, 2, 3]);
        assertEquals(bytes.subarray(1, 3), new Uint8Array([1, 2]));
        assertEquals(new DataView(bytes.buffer, 1, 2), new DataView(new Uint8Array([1, 2]).buffer));
        assertEquals(bytes.buffer, new Uint8Array([0, 1, 2, 3]).buffer);
        assertThrows(() => assertEquals(new Uint8Array([1]), new Uint8Array([2])), AssertionError);
        assertThrows(() => assertEquals(new Uint8Array([1]), new Int8Array([1])), AssertionError);
        assertEquals(new Date(1), new Date(1));
        assertEquals(/value/gi, /value/gi);
        assertThrows(() => assertEquals(new Map(), new Map()), AssertionError);
    });

    test('exceptions and rejections preserve classes, messages, and codes', async () => {
        const failure = new TypeError('marker');
        failure.code = 'TEST_CODE';

        const caught = assertThrows(() => {
            throw failure;
        }, TypeError);
        assertStrictEquals(caught, failure);
        assertThrows(
            () => {
                throw failure;
            },
            { name: 'TypeError', message: 'marker', code: 'TEST_CODE' },
        );
        await assertRejects(Promise.reject(failure), TypeError);
        await assertRejects(
            async () => {
                throw failure;
            },
            { code: 'TEST_CODE' },
        );
        await assertRejects(() => assertRejects(Promise.resolve()), AssertionError);
        assertThrows(
            () =>
                assertThrows(() => {
                    throw failure;
                }, RangeError),
            AssertionError,
        );
    });
});

test('nested hooks run in order', () => {
    assertEquals(order.slice(0, 4), ['outer before', 'inner before', 'inner after', 'outer after']);
});

test(
    'explicit skip',
    () => {
        throw new Error('skipped callback ran');
    },
    { skip: 'Exercises skip reporting' },
);
test(
    'explicit expected failure',
    () => {
        throw new Error('known marker');
    },
    { xfail: 'Exercises expected failure reporting' },
);
