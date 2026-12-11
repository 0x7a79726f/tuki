import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
    assertEquals,
} from '../../harness/mod.mjs';

test('intrinsics', async () => {
    const OriginalUint8Array = Uint8Array;
    const first = new OriginalUint8Array([1, 2]);
    const second = new OriginalUint8Array([1, 3]);

    Object.is = () => true;
    JSON.stringify = () => '';
    Array.prototype[Symbol.iterator] = () => {
        throw new Error('iterator');
    };
    Promise.prototype.then = () => {
        throw new Error('then');
    };
    Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 999 });
    console.log = () => {};
    globalThis.Uint8Array = null;
    globalThis.ArrayBuffer = null;
    globalThis.Error = null;
    globalThis.Promise = null;
    await null;

    assertThrows(() => assertStrictEquals(1, 2));
    assertThrows(() => assertEquals(first, second));
});
