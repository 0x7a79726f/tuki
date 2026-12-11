// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('lazily loaded web crypto ignores intrinsics mutated before first use', async () => {
    // Web IDL sequence conversion must use the user-visible array iterator, so
    // it is not replaced here.
    Promise.prototype.then = function () {
        throw new Error('then used');
    };
    Object.freeze = () => {
        throw new Error('freeze used');
    };
    Array.prototype.includes = () => {
        throw new Error('includes used');
    };
    Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 1024 });
    DOMException.prototype.constructor = null;

    equal(crypto.getRandomValues(new Uint8Array(4)).length, 4);

    const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', key, ascii('data'));

    equal(signature.byteLength, 32);
});
