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
