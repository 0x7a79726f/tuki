import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

const encoder = new TextEncoder();

function hex(buffer) {
    return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join(
        '',
    );
}

function bytes(text) {
    return Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
}

async function rejection(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('Expected the promise to reject');
}

test('AES-GCM keys generate, export and import', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
        'decrypt',
        'encrypt',
    ]);

    equal(key.type, 'secret');
    equal(key.algorithm.name, 'AES-GCM');
    equal(key.algorithm.length, 256);
    equal(key.usages.join(), 'encrypt,decrypt');

    const raw = await crypto.subtle.exportKey('raw', key);
    equal(raw.byteLength, 32);

    const jwk = await crypto.subtle.exportKey('jwk', key);
    equal(jwk.alg, 'A256GCM');
    equal(jwk.kty, 'oct');
    equal(jwk.ext, true);
    equal(jwk.key_ops.join(), 'encrypt,decrypt');

    const imported = await crypto.subtle.importKey('jwk', jwk, 'AES-GCM', false, ['decrypt']);
    equal(imported.algorithm.length, 256);
    equal(imported.extractable, false);
    equal((await rejection(crypto.subtle.exportKey('raw', imported))).name, 'InvalidAccessError');

    const generate = (length, usages = ['encrypt']) =>
        rejection(crypto.subtle.generateKey({ name: 'AES-GCM', length }, true, usages));
    equal((await generate(100)).name, 'OperationError');
    equal((await generate(128, ['sign'])).name, 'SyntaxError');
    equal((await generate(128, [])).name, 'SyntaxError');

    const short = rejection(
        crypto.subtle.importKey('raw', new Uint8Array(15), 'AES-GCM', true, ['encrypt']),
    );
    equal((await short).name, 'DataError');
});

test('AES-GCM encryption matches the GCM test vectors', async () => {
    const key = await crypto.subtle.importKey(
        'raw',
        bytes('feffe9928665731c6d6a8f9467308308'),
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
    );
    const plaintext = bytes(
        'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72' +
            '1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39',
    );
    const algorithm = {
        name: 'AES-GCM',
        iv: bytes('cafebabefacedbaddecaf888'),
        additionalData: bytes('feedfacedeadbeeffeedfacedeadbeefabaddad2'),
    };

    const sealed = await crypto.subtle.encrypt(algorithm, key, plaintext);
    equal(hex(sealed).slice(-32), '5bc94fbc3221a5db94fae95ae7121a47');
    equal(hex(await crypto.subtle.decrypt(algorithm, key, sealed)), hex(plaintext));
});

test('AES-GCM honors tag lengths, IV lengths and authentication', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, false, [
        'encrypt',
        'decrypt',
    ]);
    const message = encoder.encode('server action payload');

    for (const [ivLength, tagLength] of [
        [12, 32],
        [16, 96],
        [13, 128],
    ]) {
        const algorithm = { name: 'AES-GCM', iv: new Uint8Array(ivLength).fill(3), tagLength };
        const sealed = await crypto.subtle.encrypt(algorithm, key, message);

        equal(sealed.byteLength, message.length + tagLength / 8);
        equal(
            new TextDecoder().decode(await crypto.subtle.decrypt(algorithm, key, sealed)),
            'server action payload',
        );

        const tampered = new Uint8Array(sealed);
        tampered[0] ^= 1;
        equal(
            (await rejection(crypto.subtle.decrypt(algorithm, key, tampered))).name,
            'OperationError',
        );
    }

    const iv = new Uint8Array(12);
    const shortIv = rejection(
        crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(8) }, key, message),
    );
    equal((await shortIv).name, 'OperationError');

    const invalidTag = rejection(
        crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 40 }, key, message),
    );
    equal((await invalidTag).name, 'OperationError');

    const missingIv = rejection(crypto.subtle.encrypt({ name: 'AES-GCM' }, key, message));
    equal((await missingIv).name, 'TypeError');

    const tooShort = rejection(
        crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, new Uint8Array(8)),
    );
    equal((await tooShort).name, 'OperationError');

    const signOnly = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
    ]);
    const wrongKey = rejection(crypto.subtle.encrypt({ name: 'AES-GCM', iv }, signOnly, message));
    equal((await wrongKey).name, 'InvalidAccessError');

    const cbc = rejection(
        crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, message),
    );
    assert((await cbc).name === 'NotSupportedError' || (await cbc).name === 'InvalidAccessError');
});

test('AES-GCM keys can be derived', async () => {
    const base = await crypto.subtle.importKey('raw', encoder.encode('secret'), 'PBKDF2', false, [
        'deriveKey',
    ]);
    const key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode('salt'), iterations: 1000 },
        base,
        { name: 'AES-GCM', length: 192 },
        true,
        ['encrypt'],
    );

    equal(key.algorithm.length, 192);
    equal((await crypto.subtle.exportKey('raw', key)).byteLength, 24);
});
