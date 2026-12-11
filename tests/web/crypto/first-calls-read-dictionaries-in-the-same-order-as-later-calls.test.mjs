// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('first calls read dictionaries in the same order as later calls', async () => {
    const accesses = [];

    function recorded(values) {
        return new Proxy(values, {
            get(target, key, receiver) {
                accesses.push(String(key));

                return Reflect.get(target, key, receiver);
            },
        });
    }

    const first = crypto.subtle.importKey(
        'raw',
        ascii('key'),
        recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
        true,
        ['sign'],
    );
    const firstAccesses = accesses.splice(0);

    await first;

    const second = crypto.subtle.importKey(
        'raw',
        ascii('key'),
        recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
        true,
        ['sign'],
    );

    await second;

    assert(firstAccesses.length > 0, 'dictionary members were read synchronously');
    equal(firstAccesses.join(), accesses.join());
});
