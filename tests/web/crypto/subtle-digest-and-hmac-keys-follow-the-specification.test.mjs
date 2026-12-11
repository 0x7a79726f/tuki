// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from './helpers.mjs';

test('subtle digest and hmac keys follow the specification', async () => {
    const abc = ascii('abc');

    equal(
        hex(await crypto.subtle.digest('SHA-256', abc)),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    equal(
        hex(await crypto.subtle.digest({ name: 'sha-1' }, abc.buffer)),
        'a9993e364706816aba3e25717850c26c9cd0d89d',
    );
    equal((await crypto.subtle.digest('SHA-512', new Uint8Array(1 << 20))).byteLength, 64);

    await rejectsLike(crypto.subtle.digest('MD5', abc), { name: 'NotSupportedError' });
    await rejectsLike(crypto.subtle.digest({}, abc), { name: 'TypeError' });
    await rejectsLike(crypto.subtle.digest('SHA-256', 'abc'), { name: 'TypeError' });
    await rejectsLike(crypto.subtle.digest('SHA-256'), { name: 'TypeError' });
    await rejectsLike(SubtleCrypto.prototype.digest.call({}, 'SHA-256', abc), {
        name: 'TypeError',
    });
    await rejectsLike(crypto.subtle.encrypt({ name: 'AES-GCM' }, null, abc), {
        name: 'NotSupportedError',
    });

    const generated = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, [
        'verify',
        'sign',
        'sign',
    ]);

    equal(generated.type, 'secret');
    equal(generated.extractable, true);
    equal(generated.usages.join(','), 'sign,verify');
    equal(generated.usages, generated.usages);
    equal(generated.algorithm, generated.algorithm);
    equal(
        JSON.stringify(generated.algorithm),
        '{"name":"HMAC","hash":{"name":"SHA-256"},"length":512}',
    );
    equal((await crypto.subtle.exportKey('raw', generated)).byteLength, 64);
    assert(generated instanceof CryptoKey, 'CryptoKey instance');
    throwsLike(() => new CryptoKey(), { name: 'TypeError' });

    // RFC 4231 test case 2.
    const keyBytes = ascii('Jefe');
    const message = ascii('what do ya want for nothing?');
    const key = await crypto.subtle.importKey(
        'raw',
        keyBytes,
        { name: 'HMAC', hash: { name: 'SHA-256' } },
        false,
        ['sign', 'verify'],
    );
    const signature = await crypto.subtle.sign('HMAC', key, message);

    equal(hex(signature), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
    equal(key.algorithm.length, 32);
    assert(await crypto.subtle.verify('HMAC', key, signature, message), 'verifies');
    const wrongSignature = new Uint8Array(32);
    const shortSignature = new Uint8Array(3);

    assert(!(await crypto.subtle.verify('HMAC', key, wrongSignature, message)), 'rejects');
    assert(!(await crypto.subtle.verify('HMAC', key, shortSignature, message)), 'length');

    await rejectsLike(crypto.subtle.exportKey('raw', key), { name: 'InvalidAccessError' });

    const signOnly = await crypto.subtle.importKey(
        'raw',
        keyBytes,
        { name: 'HMAC', hash: 'SHA-256' },
        true,
        ['sign'],
    );

    await rejectsLike(crypto.subtle.verify('HMAC', signOnly, signature, message), {
        name: 'InvalidAccessError',
    });
    await rejectsLike(crypto.subtle.sign({ name: 'HMAC' }, {}, message), {
        name: 'TypeError',
    });

    const jwk = await crypto.subtle.exportKey('jwk', signOnly);

    equal(
        JSON.stringify(jwk),
        '{"alg":"HS256","ext":true,"k":"SmVmZQ","key_ops":["sign"],"kty":"oct"}',
    );

    const imported = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'HMAC', hash: 'SHA-256' },
        true,
        ['sign'],
    );

    equal(hex(await crypto.subtle.sign('HMAC', imported, message)), hex(signature));

    const hmacSha256 = { name: 'HMAC', hash: 'SHA-256' };

    function importHmac(format, data, usages) {
        return crypto.subtle.importKey(format, data, hmacSha256, true, usages);
    }

    function generateHmac(length) {
        return crypto.subtle.generateKey({ ...hmacSha256, length }, true, ['sign']);
    }

    const invalidImports = [
        ['jwk', { ...jwk, alg: 'HS512' }, ['sign'], 'DataError'],
        ['jwk', { ...jwk, k: 'SmVmZQ==' }, ['sign'], 'DataError'],
        ['jwk', { ...jwk, key_ops: ['sign', 'sign'] }, ['sign'], 'DataError'],
        ['jwk', new Uint8Array(4), ['sign'], 'TypeError'],
        ['raw', new Uint8Array(0), ['sign'], 'DataError'],
        ['raw', keyBytes, [], 'SyntaxError'],
        ['raw', keyBytes, ['encrypt'], 'SyntaxError'],
        ['raw', keyBytes, ['bogus'], 'TypeError'],
        ['raw-secret', keyBytes, ['sign'], 'TypeError'],
        ['spki', keyBytes, ['sign'], 'NotSupportedError'],
    ];

    for (const [format, data, usages, name] of invalidImports) {
        await rejectsLike(importHmac(format, data, usages), { name });
    }

    await rejectsLike(generateHmac(0), { name: 'OperationError' });
    await rejectsLike(generateHmac(-1), { name: 'TypeError' });
    await rejectsLike(crypto.subtle.generateKey({ name: 'HMAC' }, true, ['sign']), {
        name: 'TypeError',
    });
});
