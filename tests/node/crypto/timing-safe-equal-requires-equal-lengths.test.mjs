// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import { timingSafeEqual } from 'node:crypto';

test('timing safe equal requires equal lengths', async () => {
    assert(timingSafeEqual(Buffer.from('abc'), ascii('abc')), 'equal');
    assert(!timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3])), 'different');
    assert(timingSafeEqual(new Uint16Array([1]), new Uint8Array([1, 0]).buffer), 'views');

    throwsLike(() => timingSafeEqual(new Uint8Array(1), new Uint8Array(2)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH',
    });
    throwsLike(() => timingSafeEqual('a', 'a'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
});
