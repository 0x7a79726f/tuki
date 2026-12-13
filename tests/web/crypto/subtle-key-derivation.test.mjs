import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { rejectsLike, ascii, hex } from './helpers.mjs';

test('PBKDF2 derives bits from the exact BufferSource ranges', async () => {
    const subtle = crypto.subtle;
    const password = ascii('_password_');
    const salt = ascii('_salt_');
    const key = await subtle.importKey('raw', password.subarray(1, 9), 'pbkdf2', false, [
        'deriveBits',
        'deriveKey',
    ]);
    equal(key.type, 'secret');
    equal(key.algorithm.name, 'PBKDF2');
    equal(key.extractable, false);
    equal(Object.keys(key.algorithm).length, 1);
    const params = {
        name: 'pBkDf2',
        hash: { name: 'sha-256' },
        salt: new DataView(salt.buffer, 1, 4),
        iterations: 2,
    };
    const pending = subtle.deriveBits(params, key, 256);
    password.fill(0);
    salt.fill(0);
    equal(hex(await pending), 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43');
    const hmac = await subtle.deriveKey(
        { ...params, salt: ascii('salt') },
        key,
        { name: 'HMAC', hash: 'SHA-256', length: 256 },
        true,
        ['sign', 'verify'],
    );
    equal(
        hex(await subtle.exportKey('raw', hmac)),
        'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43',
    );
    const signature = await subtle.sign('HMAC', hmac, ascii('Client Key'));
    assert(await subtle.verify('HMAC', hmac, signature, ascii('Client Key')));
    assert(!(await subtle.verify('HMAC', hmac, signature, ascii('Server Key'))));
});

test('HKDF matches RFC 5869 test case 1 and can derive HMAC keys', async () => {
    const subtle = crypto.subtle;
    const material = new Uint8Array(22).fill(0x0b);
    const key = await subtle.importKey('raw', material, 'hkdf', false, ['deriveBits', 'deriveKey']);
    const params = {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
        info: Uint8Array.from([240, 241, 242, 243, 244, 245, 246, 247, 248, 249]),
    };
    const expected =
        '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865';
    equal(hex(await subtle.deriveBits(params, key, 336)), expected);
    const derived = await subtle.deriveKey(
        params,
        key,
        { name: 'HMAC', hash: 'SHA-256', length: 336 },
        true,
        ['sign'],
    );
    equal(hex(await subtle.exportKey('raw', derived)), expected);
    await rejectsLike(subtle.deriveBits(params, key, (255 * 32 + 1) * 8), {
        name: 'OperationError',
    });
});

test('derivation validates key algorithm, usage, extractability, parameters and lengths', async () => {
    const subtle = crypto.subtle;
    for (const name of ['PBKDF2', 'HKDF']) {
        const params = {
            name,
            hash: 'SHA-256',
            salt: new Uint8Array(0),
            info: new Uint8Array(0),
            iterations: 1,
        };
        await rejectsLike(subtle.importKey('raw', ascii('p'), name, true, ['deriveBits']), {
            name: 'SyntaxError',
        });
        await rejectsLike(subtle.importKey('raw', ascii('p'), name, false, ['sign']), {
            name: 'SyntaxError',
        });
        await rejectsLike(subtle.importKey('raw', ascii('p'), name, false, []), {
            name: 'SyntaxError',
        });
        const key = await subtle.importKey('raw', new Uint8Array(0), name, false, ['deriveBits']);
        await rejectsLike(subtle.exportKey('raw', key), { name: 'NotSupportedError' });
        await rejectsLike(subtle.deriveBits(params, key, null), { name: 'OperationError' });
        await rejectsLike(subtle.deriveBits(params, key, 7), { name: 'OperationError' });
        // WebCryptoAPI/derive_bits_keys/derived_bits_length_testcases.js
        // specifies [EnforceRange] for the nullable unsigned long length.
        for (const length of [NaN, Infinity, -8, 2 ** 32 + 8]) {
            await rejectsLike(subtle.deriveBits(params, key, length), { name: 'TypeError' });
        }
        await rejectsLike(subtle.deriveBits({ ...params, hash: 'MD5' }, key, 256), {
            name: 'NotSupportedError',
        });
        await rejectsLike(subtle.deriveBits({ name }, key, 256), { name: 'TypeError' });
        await rejectsLike(
            subtle.deriveKey(params, key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
            { name: 'InvalidAccessError' },
        );
        const wrong = await subtle.importKey(
            'raw',
            ascii('p'),
            name === 'HKDF' ? 'PBKDF2' : 'HKDF',
            false,
            ['deriveBits'],
        );
        await rejectsLike(subtle.deriveBits(params, wrong, 256), { name: 'InvalidAccessError' });
        if (name === 'PBKDF2')
            await rejectsLike(subtle.deriveBits({ ...params, iterations: 0 }, key, 256), {
                name: 'OperationError',
            });
        equal((await subtle.deriveBits(params, key, 0)).byteLength, 0);
    }
});
