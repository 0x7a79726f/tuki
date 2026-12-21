// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import crypto, { createHash, createHmac, getHashes, hash, Hash } from 'node:crypto';

test('hashes and hmacs match published vectors', async () => {
    const vectors = [
        ['md5', 'abc', '900150983cd24fb0d6963f7d28e17f72'],
        ['sha1', 'abc', 'a9993e364706816aba3e25717850c26c9cd0d89d'],
        ['sha256', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
        [
            'sha384',
            'abc',
            'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed' +
                '8086072ba1e7cc2358baeca134c825a7',
        ],
        [
            'sha512',
            'abc',
            'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a' +
                '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
        ],
    ];

    for (const [algorithm, input, expected] of vectors) {
        equal(createHash(algorithm).update(input).digest('hex'), expected);
    }

    equal(createHash('SHA-256').update('abc').digest('hex'), vectors[2][2]);
    equal(createHash('RSA-SHA1').update('abc').digest('hex'), vectors[1][2]);
    equal(createHash('sha2-512').update('abc').digest('hex'), vectors[4][2]);

    const incremental = createHash('sha256')
        .update('a')
        .update(new Uint8Array([98, 99]));

    equal(incremental.digest('hex'), vectors[2][2]);

    const prefix = createHash('md5').update('a');
    const copy = prefix.copy();

    equal(copy.update('bc').digest('hex'), vectors[0][2]);
    equal(prefix.digest('hex'), '0cc175b9c0f1b6a831c399e269772661');

    const digest = createHash('sha1').update('').digest();

    assert(Buffer.isBuffer(digest), 'digest() returns a Buffer');
    equal(digest.length, 20);

    const hexInput = createHash('sha1').update('6162', 'hex').digest('hex');
    const loneSurrogate = createHash('sha1').update('\ud800').digest('hex');
    const replacement = createHash('sha1').update(Buffer.from('�')).digest('hex');
    const unknownEncoding = createHash('sha1').update('x', 'unknown').digest('hex');

    equal(hexInput, createHash('sha1').update('ab').digest('hex'));
    equal(loneSurrogate, replacement);
    equal(unknownEncoding, createHash('sha1').update('x').digest('hex'));

    const finalized = createHash('sha256');

    finalized.digest();
    throwsLike(() => finalized.digest(), { code: 'ERR_CRYPTO_HASH_FINALIZED' });
    throwsLike(() => finalized.update('x'), { code: 'ERR_CRYPTO_HASH_FINALIZED' });
    throwsLike(() => finalized.copy(), { code: 'ERR_CRYPTO_HASH_FINALIZED' });

    throwsLike(() => createHash('sha3-256'), {
        name: 'Error',
        message: 'Digest method not supported',
    });
    throwsLike(() => createHash(1), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => createHash('sha256', { outputLength: 16 }), {
        code: 'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH',
    });
    throwsLike(() => createHash('sha256').update('abc', 'hex'), {
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => createHash('sha256').update(1), { code: 'ERR_INVALID_ARG_TYPE' });

    equal(createHash('sha256', { outputLength: 32 }).digest().length, 32);
    assert(createHash('md5') instanceof Hash, 'Hash class');

    const rfc4231Key = Buffer.alloc(20, 0x0b);
    const hmac = createHmac('sha256', rfc4231Key).update('Hi There');

    equal(hmac.digest('hex'), 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
    equal(hmac.digest('hex'), '');
    throwsLike(() => hmac.update('x'), { code: 'ERR_CRYPTO_HASH_FINALIZED' });

    const rfc2202 = createHmac('md5', 'Jefe').update('what do ya want for nothing?');

    equal(rfc2202.digest('hex'), '750c783e6ab0b503eaa86e310a5db738');

    const hexKey = createHmac('sha1', '6b6579', { encoding: 'hex' }).digest('hex');

    equal(hexKey, createHmac('sha1', 'key').digest('hex'));

    throwsLike(() => createHmac('nope', 'key'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_DIGEST',
        message: 'Invalid digest: nope',
    });
    throwsLike(() => createHmac('sha256', 1), { code: 'ERR_INVALID_ARG_TYPE' });

    const hashes = getHashes();

    assert(hashes.includes('sha256') && hashes.includes('RSA-SHA512'), 'hash names');
    hashes.push('mutated');
    assert(!getHashes().includes('mutated'), 'getHashes() returns a copy');

    for (const name of getHashes()) {
        createHash(name).update('x').digest();
    }

    equal(crypto.createHash, createHash);

    equal(hash('sha256', 'abc'), vectors[2][2]);
    equal(hash('sha256', 'abc', 'hex'), vectors[2][2]);
    equal(hash('sha256', 'abc', 'base64'), Buffer.from(vectors[2][2], 'hex').toString('base64'));
    equal(hash('sha256', 'abc', 'buffer').toString('hex'), vectors[2][2]);
    equal(hash('SHA-256', 'abc', { outputEncoding: 'HEX' }), vectors[2][2]);
    equal(
        hash('sha1', Buffer.from('abc'), { outputEncoding: 'buffer' }).toString('hex'),
        vectors[1][2],
    );
    equal(hash('md5', new DataView(Uint8Array.from([97, 98, 99]).buffer), 'hex'), vectors[0][2]);
    equal(hash('sha256', 'abc', { outputLength: 32 }), vectors[2][2]);
    equal(hash('sha256', 'abc', { outputEncoding: null }), vectors[2][2]);
    throwsLike(() => hash('nope', 'abc'), {
        name: 'Error',
        message: 'Digest method nope is not supported',
    });
    throwsLike(() => hash(1, 'abc'), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hash('sha256', new ArrayBuffer(1)), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hash('sha256', 'abc', 1), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hash('sha256', 'abc', 'nope'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => hash('sha256', 'abc', { outputEncoding: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hash('sha256', 'abc', { outputLength: 16 }), {
        name: 'Error',
        message: 'Output length 16 is invalid for sha256, which does not support XOF',
    });
    throwsLike(() => hash('sha256', 'abc', { functionName: 'x' }), {
        name: 'Error',
        message: 'Digest options are not supported',
    });
    throwsLike(() => hash('sha256', 'abc', { functionName: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hash('sha256', 'abc', { customization: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hash('sha256', 'abc', { functionName: 'a\0b' }), {
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => hash('sha256', 'abc', { customization: new Uint8Array([0]) }), {
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => hash('sha256', 'abc', { outputLength: 16, customization: 'x' }), {
        name: 'Error',
        message: 'Output length 16 is invalid for sha256, which does not support XOF',
    });
    const detached = new Uint8Array([0]);
    const detachedBuffer = detached.buffer;

    structuredClone(detachedBuffer, { transfer: [detachedBuffer] });
    throwsLike(() => hash('sha256', 'abc', { customization: detached }), {
        name: 'Error',
        message: 'Digest options are not supported',
    });
});
