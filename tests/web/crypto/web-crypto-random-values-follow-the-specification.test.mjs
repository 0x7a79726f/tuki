// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('web crypto random values follow the specification', async () => {
    const array = new Uint16Array(8);

    equal(crypto.getRandomValues(array), array);
    equal(crypto.getRandomValues(new Uint8Array(65536)).length, 65536);
    equal(crypto.getRandomValues(new BigInt64Array(2)).length, 2);

    throwsLike(() => crypto.getRandomValues(new Uint8Array(65537)), {
        name: 'QuotaExceededError',
        code: 22,
    });
    throwsLike(() => crypto.getRandomValues(new Float32Array(1)), {
        name: 'TypeMismatchError',
        code: 17,
    });
    throwsLike(() => crypto.getRandomValues(new DataView(new ArrayBuffer(1))), {
        name: 'TypeMismatchError',
    });
    throwsLike(() => crypto.getRandomValues(new ArrayBuffer(1)), { name: 'TypeError' });
    throwsLike(() => crypto.getRandomValues(), { name: 'TypeError' });
    throwsLike(() => Crypto.prototype.getRandomValues.call({}, new Uint8Array(1)), {
        name: 'TypeError',
    });
    throwsLike(() => new Crypto(), { name: 'TypeError' });

    const resizable = new ArrayBuffer(4, { maxByteLength: 8 });

    throwsLike(() => crypto.getRandomValues(new Uint8Array(resizable)), {
        name: 'TypeError',
    });

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    assert(uuid.test(crypto.randomUUID()), 'UUID format');
});
