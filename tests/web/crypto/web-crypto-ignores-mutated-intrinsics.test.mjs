// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('web crypto ignores mutated intrinsics', async () => {
    const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-1' }, true, ['sign']);
    const data = new Uint8Array([1, 2, 3]);

    Array.prototype[Symbol.iterator] = function () {
        throw new Error('array iterator used');
    };
    Promise.prototype.then = function () {
        throw new Error('then used');
    };
    Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 1024 });
    Object.defineProperty(typedArrayPrototype(), 'buffer', {
        get: () => new ArrayBuffer(1),
    });
    Uint8Array.prototype.set = function () {
        throw new Error('set used');
    };
    DOMException.prototype.constructor = null;
    JSON.stringify = () => '';

    function typedArrayPrototype() {
        return Object.getPrototypeOf(Uint8Array.prototype);
    }

    const signature = await crypto.subtle.sign('HMAC', key, data);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const jwk = await crypto.subtle.exportKey('jwk', key);

    equal(signature.byteLength, 20);
    equal(digest.byteLength, 32);
    equal(jwk.kty, 'oct');
    equal(crypto.getRandomValues(new Uint8Array(4)).length, 4);
});
