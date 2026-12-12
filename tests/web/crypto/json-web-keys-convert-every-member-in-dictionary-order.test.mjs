// META: {"runtimes":["tuki"]}
import { test, assertEquals, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { rejectsLike } from './helpers.mjs';

function recorded(values, accesses) {
    return new Proxy(values, {
        get(target, key, receiver) {
            if (typeof key === 'string') {
                accesses.push(key);
            }

            return Reflect.get(target, key, receiver);
        },
    });
}

test('json web keys convert every member in dictionary order', async () => {
    const accesses = [];
    const jwk = recorded({ kty: 'oct', k: 'a2V5', alg: 'HS256', ext: true }, accesses);
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'HMAC', hash: 'SHA-256' }, true, [
        'sign',
    ]);

    assertEquals(accesses, [
        'alg',
        'crv',
        'd',
        'dp',
        'dq',
        'e',
        'ext',
        'k',
        'key_ops',
        'kty',
        'n',
        'oth',
        'p',
        'q',
        'qi',
        'use',
        'x',
        'y',
    ]);
    equal(key.algorithm.length, 24);
});

test('json web key members use their Web IDL types', async () => {
    const algorithm = { name: 'HMAC', hash: 'SHA-256' };

    await rejectsLike(
        crypto.subtle.importKey('jwk', { kty: 'oct', k: 'a2V5', oth: 1 }, algorithm, true, [
            'sign',
        ]),
        { name: 'TypeError' },
    );
    await rejectsLike(
        crypto.subtle.importKey('jwk', { kty: 'oct', k: Symbol() }, algorithm, true, ['sign']),
        { name: 'TypeError' },
    );
    await rejectsLike(crypto.subtle.importKey('jwk', 1, algorithm, true, ['sign']), {
        name: 'TypeError',
    });

    const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'oct', k: 'a2V5', oth: [{ r: 1, d: 2, t: 3 }], key_ops: new Set(['sign']) },
        algorithm,
        true,
        ['sign'],
    );

    equal(key.type, 'secret');
});
