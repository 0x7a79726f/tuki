// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('first calls keep exceptions and rejections', async () => {
    throwsLike(() => crypto.getRandomValues(), { name: 'TypeError' });

    const invalidReceiver = SubtleCrypto.prototype.digest.call({}, 'SHA-256', ascii(''));

    assert(invalidReceiver instanceof Promise, 'brand check returns a promise');
    await rejectsLike(invalidReceiver, { name: 'TypeError' });

    const missing = crypto.subtle.digest();

    assert(missing instanceof Promise, 'argument count check returns a promise');
    await rejectsLike(missing, { name: 'TypeError' });

    await rejectsLike(crypto.subtle.digest('MD5', ascii('')), {
        name: 'NotSupportedError',
    });
});
