import assert, { AssertionError } from 'node:assert';
import strict from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('assert exports and strict alias', () => {
    equal(assert.strict, strict);
    equal(strict.equal, assert.strictEqual);
    equal(strict.deepEqual, assert.deepStrictEqual);
    assert.equal(1, '1');
    assert.strictEqual(NaN, NaN);
    assertThrows(() => strict.equal(1, '1'), { code: 'ERR_ASSERTION' });
    assertThrows(() => assert(false), AssertionError);
});

test('deep comparison, cycles, symbols and collections', () => {
    const key = Symbol('key');
    const a = { [key]: 1, map: new Map([[{ x: 1 }, new Set([1, 2])]]) };
    const b = { [key]: 1, map: new Map([[{ x: 1 }, new Set([2, 1])]]) };
    a.self = a;
    b.self = b;
    assert.deepStrictEqual(a, b);
    equal(isDeepStrictEqual(a, b), true);
    b[key] = 2;
    assert.notDeepStrictEqual(a, b);
    assert.deepStrictEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]));
    assert.notDeepStrictEqual(new Date(1), new Date(2));
    assert.notDeepStrictEqual(-0, 0);
    assert.notDeepStrictEqual([,], [undefined]);
});

test('exceptions and asynchronous rejections', async () => {
    assert.throws(() => {
        throw new TypeError('marker');
    }, TypeError);
    assert.throws(() => {
        throw new Error('marker');
    }, /marker/);
    assert.throws(
        () => {
            throw new Error('marker');
        },
        { message: /marker/ },
    );
    await assert.rejects(Promise.reject(new Error('marker')), /marker/);
    await assert.doesNotReject(async () => 1);
    assert.match('hello', /ell/);
    assert.doesNotMatch('hello', /world/);
});

test('Assert instances, missing arguments and partial comparisons', () => {
    const instance = new assert.Assert({ skipPrototype: true });
    equal(instance.equal, instance.strictEqual);
    const loose = new assert.Assert({ strict: false });
    loose.equal(1, '1');
    assertThrows(() => assert.Assert(), { code: 'ERR_CONSTRUCT_CALL_REQUIRED' });
    assertThrows(() => assert.deepEqual({}), { code: 'ERR_MISSING_ARGS' });
    instance.deepStrictEqual(Object.create(null, { a: { value: 1, enumerable: true } }), { a: 1 });
    assert.partialDeepStrictEqual({ a: [1, 2, 3], b: true }, { a: [1, 3] });
    assert.partialDeepStrictEqual(
        new Map([
            [1, { x: 1, y: 2 }],
            [2, 3],
        ]),
        new Map([[1, { x: 1 }]]),
    );
    assert.partialDeepStrictEqual(new Set([1, 2, 3]), new Set([2]));
    assertThrows(() => assert.partialDeepStrictEqual([1, 2], [2, 1]), { code: 'ERR_ASSERTION' });
    assertThrows(() => assert.partialDeepStrictEqual({ a: 1 }, { a: 2 }), {
        code: 'ERR_ASSERTION',
    });
    equal(strict.Assert, assert.Assert);
    equal(strict.partialDeepStrictEqual, assert.partialDeepStrictEqual);
});

test('AssertionError metadata and CallTracker', () => {
    const error = new AssertionError({ actual: 1, expected: 2, operator: 'strictEqual' });
    equal(error.message, 'Expected values to be strictly equal:\n\n1 !== 2\n');
    equal(error.generatedMessage, true);
    equal(error.toString(), 'AssertionError [ERR_ASSERTION]: ' + error.message);
    equal(error.diff, 'simple');
    const tracker = new assert.CallTracker();
    const tracked = tracker.calls(function add(n) {
        return this.value + n;
    }, 2);
    const receiver = { value: 3, tracked };
    equal(receiver.tracked(2), 5);
    equal(tracker.getCalls(tracked)[0].thisArg, receiver);
    equal(tracker.getCalls(tracked)[0].arguments[0], 2);
    equal(tracker.report()[0].actual, 1);
    assertThrows(() => tracker.verify(), { code: 'ERR_ASSERTION' });
    receiver.tracked(4);
    tracker.verify();
    tracker.reset(tracked);
    equal(tracker.getCalls(tracked).length, 0);
    assertThrows(() => tracker.getCalls(() => {}), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('exception validation reports mismatches as assertion failures', async () => {
    assertThrows(
        () =>
            assert.throws(() => {
                throw new Error('wrong');
            }, TypeError),
        { code: 'ERR_ASSERTION' },
    );
    assertThrows(
        () =>
            assert.throws(() => {
                throw new Error('wrong');
            }, /right/),
        { code: 'ERR_ASSERTION' },
    );
    assertThrows(
        () =>
            assert.throws(() => {
                throw new Error('wrong');
            }, {}),
        { code: 'ERR_INVALID_ARG_VALUE' },
    );
    await assert.rejects(assert.rejects(42), { code: 'ERR_INVALID_ARG_TYPE' });
    await assert.rejects(
        assert.rejects(() => 42),
        { code: 'ERR_INVALID_RETURN_VALUE' },
    );
    assertThrows(() => assert.match(42, /42/), { code: 'ERR_ASSERTION' });
    assert.partialDeepStrictEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 3]));
});
