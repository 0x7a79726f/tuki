// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import {
    ECDH,
    createECDH,
    createPrivateKey,
    createPublicKey,
    diffieHellman,
    generateKeyPairSync,
    privateEncrypt,
    publicDecrypt,
} from 'node:crypto';
import { rsaPrivateKeyPem } from './fixtures/asymmetric-keys.mjs';

const rsaPrivate = createPrivateKey(rsaPrivateKeyPem);
const rsaPublic = createPublicKey(rsaPrivate);

test('privateEncrypt and publicDecrypt match Node raw RSA vectors', () => {
    const encrypted = privateEncrypt(rsaPrivate, Buffer.from('tuki'));

    equal(
        encrypted.toString('hex'),
        '6302ac95c84eefb38c699621a4c7b58905e38b771d68ee7ddbf0f767cd64d6b6' +
            '382a318e95ec8b137edb8c36372247be0a7eec64ec54990e99d22f8da4b0a81d' +
            'a3c0bc529ccbd262d56fbcc36be69476a35ffccf33f1748bf9601309186916a4' +
            'ec4342f9b523127c5cce1269cfa9cfe2fa2cb8f3708afa6de6a05416f47dd88d',
    );
    equal(publicDecrypt(rsaPublic, encrypted).toString(), 'tuki');
    equal(publicDecrypt(rsaPrivate, encrypted).toString(), 'tuki', 'private key derives public');

    const raw = Buffer.alloc(128, 0x11);
    const rawEncrypted = privateEncrypt({ key: rsaPrivate, padding: 3 }, raw);

    equal(
        rawEncrypted.toString('hex'),
        '940a0add89f7cb5b095966823e8ffe3f2c72349b845d3654e05fdadebb02dd96' +
            '9c9a7a4e1c9bee223233b3f51f3f89f52636d6759abb1dbeee19ed8302886404' +
            '20fb27205748f857e240ac3256be912c3b0a3b06005491e3603d602939b33a30' +
            'bbfff71e2d4b770ef62b6033ae2daa964aecff46cb53564de52345502c4f4b64',
    );
    equal(
        publicDecrypt({ key: rsaPublic, padding: 3 }, rawEncrypted).toString('hex'),
        raw.toString('hex'),
    );
    equal(publicDecrypt(rsaPublic, encrypted).toString('hex'), Buffer.from('tuki').toString('hex'));

    throwsLike(() => privateEncrypt(rsaPrivate, Buffer.alloc(200)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_KEY_SIZE',
    });
    throwsLike(() => privateEncrypt({ key: rsaPrivate, padding: 3 }, Buffer.alloc(10)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_DATA_TOO_SMALL_FOR_KEY_SIZE',
    });
    throwsLike(() => publicDecrypt(rsaPublic, Buffer.alloc(128)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_BLOCK_TYPE_IS_NOT_01',
    });
    throwsLike(() => privateEncrypt({ key: rsaPrivate, padding: 4 }, Buffer.from('x')), {
        name: 'Error',
        code: 'ERR_OSSL_ILLEGAL_OR_UNSUPPORTED_PADDING_MODE',
    });
    throwsLike(() => publicDecrypt({ key: rsaPublic, padding: 2 }, encrypted), {
        name: 'Error',
        code: 'ERR_OSSL_ILLEGAL_OR_UNSUPPORTED_PADDING_MODE',
    });
    throwsLike(() => privateEncrypt(rsaPublic, Buffer.from('x')), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
    });
    throwsLike(() => publicDecrypt(rsaPublic, 1), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('publicDecrypt rejects malformed PKCS#1 v1.5 type-1 padding', () => {
    const privateKey = createPrivateKey(rsaPrivateKeyPem);
    const publicKey = createPublicKey(privateKey);
    const jwk = privateKey.export({ format: 'jwk' });
    const n = BigInt(`0x${Buffer.from(jwk.n, 'base64url').toString('hex')}`);
    const d = BigInt(`0x${Buffer.from(jwk.d, 'base64url').toString('hex')}`);
    const size = (n.toString(2).length + 7) >> 3;

    function modPow(base, exponent, modulus) {
        let result = 1n;

        base %= modulus;

        while (exponent > 0n) {
            if (exponent & 1n) {
                result = (result * base) % modulus;
            }

            exponent >>= 1n;
            base = (base * base) % modulus;
        }

        return result;
    }

    function privateEncodedMessage(em) {
        let value = 0n;

        for (const byte of em) {
            value = (value << 8n) | BigInt(byte);
        }

        let output = modPow(value, d, n);
        const bytes = Buffer.alloc(size);

        for (let index = size - 1; index >= 0; index--) {
            bytes[index] = Number(output & 0xffn);
            output >>= 8n;
        }

        return bytes;
    }

    const malformed = Buffer.alloc(size, 0xff);

    malformed[0] = 0;
    malformed[1] = 1;
    malformed[2] = 0x01; // not 0xff in the fixed header
    malformed[10] = 0; // separator at an otherwise valid position
    malformed[11] = 0x41;

    throwsLike(() => publicDecrypt(publicKey, privateEncodedMessage(malformed)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_BAD_FIXED_HEADER_DECRYPT',
        message: 'bad fixed header decrypt',
    });

    const short = Buffer.alloc(size, 0xff);

    short[0] = 0;
    short[1] = 1;
    short[2] = 0x01;
    short[3] = 0x41;

    throwsLike(() => publicDecrypt(publicKey, privateEncodedMessage(short)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_BAD_FIXED_HEADER_DECRYPT',
    });

    const early = Buffer.alloc(size, 0xff);

    early[0] = 0;
    early[1] = 1;
    early[9] = 0;
    early[10] = 0x41;

    throwsLike(() => publicDecrypt(publicKey, privateEncodedMessage(early)), {
        name: 'Error',
        code: 'ERR_OSSL_RSA_BAD_PAD_BYTE_COUNT',
    });

    const valid = Buffer.alloc(size, 0xff);

    valid[0] = 0;
    valid[1] = 1;
    valid[size - 4] = 0;
    valid[size - 3] = 0x41;
    valid[size - 2] = 0x42;
    valid[size - 1] = 0x43;

    equal(publicDecrypt(publicKey, privateEncodedMessage(valid)).toString(), 'ABC');
});

test('ECDH derives matching secrets on each supported curve', () => {
    for (const [curve, fieldSize, publicSize] of [
        ['prime256v1', 32, 65],
        ['secp384r1', 48, 97],
        ['secp521r1', 66, 133],
    ]) {
        const first = createECDH(curve);
        const second = createECDH(curve);

        assert(first instanceof ECDH, curve);

        const publicKey = first.generateKeys();

        equal(first.getPublicKey().length, publicSize, curve);
        equal(first.getPublicKey(undefined, 'compressed').length, fieldSize + 1, curve);
        equal(first.getPublicKey(undefined, 'hybrid').length, publicSize, curve);
        equal(publicKey.length, publicSize, curve);
        equal(first.getPrivateKey().length, fieldSize, curve);

        second.generateKeys();
        const secret = first.computeSecret(second.getPublicKey());
        const other = second.computeSecret(first.getPublicKey());

        assert(secret.equals(other), curve);
        equal(secret.length, fieldSize, curve);
        equal(
            first.computeSecret(second.getPublicKey('hex'), 'hex', 'hex'),
            secret.toString('hex'),
            curve,
        );
        equal(
            first.computeSecret(second.getPublicKey(undefined, 'compressed')).length,
            fieldSize,
            curve,
        );
        assert(
            ECDH.convertKey(first.getPublicKey(), curve, undefined, undefined, 'compressed').equals(
                first.getPublicKey(undefined, 'compressed'),
            ),
            curve,
        );
        assert(
            ECDH.convertKey(first.getPublicKey('hex'), curve, 'hex', 'hex', 'hybrid').length ===
                publicSize * 2,
            curve,
        );
    }
});

test('ECDH key setters, errors and conversions match Node', () => {
    const first = createECDH('prime256v1');
    const second = createECDH('prime256v1');

    first.generateKeys();
    second.setPrivateKey(first.getPrivateKey());

    assert(second.getPublicKey().equals(first.getPublicKey()), 'setPrivateKey derives public');

    const third = createECDH('prime256v1');

    third.setPublicKey(first.getPublicKey());
    assert(third.getPublicKey().equals(first.getPublicKey()), 'setPublicKey stores public');

    throwsLike(() => third.getPrivateKey(), {
        name: 'Error',
        code: 'ERR_CRYPTO_OPERATION_FAILED',
    });
    throwsLike(() => third.computeSecret(first.getPublicKey()), {
        name: 'Error',
        code: 'ERR_CRYPTO_OPERATION_FAILED',
    });
    throwsLike(() => createECDH('prime256v1').getPrivateKey(), {
        name: 'Error',
        code: 'ERR_CRYPTO_OPERATION_FAILED',
    });
    throwsLike(() => createECDH('prime256v1').getPublicKey(), {
        name: 'Error',
        code: 'ERR_CRYPTO_OPERATION_FAILED',
    });
    throwsLike(() => createECDH('P-256'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_CURVE',
    });
    throwsLike(() => createECDH('x25519'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_CURVE',
    });
    throwsLike(() => createECDH(1), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => first.getPublicKey(undefined, 'bogus'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_ECDH_INVALID_FORMAT',
    });
    throwsLike(() => first.computeSecret(Buffer.alloc(65)), {
        name: 'Error',
        code: 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY',
    });
    const scalarOne = createECDH('prime256v1');

    scalarOne.setPrivateKey(Buffer.from([1]));
    equal(scalarOne.getPrivateKey().length, 32);
    equal(
        scalarOne.getPublicKey('hex'),
        '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296' +
            '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5',
    );
    scalarOne.setPrivateKey(Buffer.from([0, 0, 0, 0, 1]));
    equal(scalarOne.getPrivateKey().length, 32);

    const paddedScalar = createECDH('prime256v1');

    paddedScalar.setPrivateKey(
        Buffer.concat([Buffer.from([0]), Buffer.alloc(31), Buffer.from([1])]),
    );
    equal(paddedScalar.getPrivateKey().length, 32);
    assert(paddedScalar.getPublicKey().equals(scalarOne.getPublicKey()), 'leading zero scalar');

    for (const [curve, fieldSize] of [
        ['secp384r1', 48],
        ['secp521r1', 66],
    ]) {
        const short = createECDH(curve);

        short.setPrivateKey(Buffer.from([1]));
        equal(short.getPrivateKey().length, fieldSize, curve);
        equal(short.getPublicKey().length, 1 + 2 * fieldSize, curve);
    }

    throwsLike(() => createECDH('prime256v1').setPrivateKey(Buffer.alloc(1)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYTYPE',
    });
    throwsLike(() => createECDH('prime256v1').setPrivateKey(Buffer.alloc(5)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYTYPE',
    });
    throwsLike(() => createECDH('prime256v1').setPrivateKey(Buffer.alloc(32)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYTYPE',
    });
    throwsLike(() => createECDH('prime256v1').setPrivateKey(Buffer.alloc(32, 0xff)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYTYPE',
    });
    throwsLike(
        () =>
            createECDH('prime256v1').setPrivateKey(
                Buffer.concat([Buffer.from([1]), Buffer.alloc(32)]),
            ),
        {
            name: 'RangeError',
            code: 'ERR_CRYPTO_INVALID_KEYTYPE',
        },
    );
    throwsLike(() => ECDH.convertKey(Buffer.alloc(10), 'prime256v1'), {
        name: 'Error',
        code: 'ERR_CRYPTO_OPERATION_FAILED',
    });
    throwsLike(() => ECDH.convertKey(Buffer.alloc(65), 'x25519'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_CURVE',
    });
});

test('diffieHellman supports EC and X25519 KeyObjects', async () => {
    const alice = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const bob = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const shared = diffieHellman({ privateKey: alice.privateKey, publicKey: bob.publicKey });
    const reverse = diffieHellman({ privateKey: bob.privateKey, publicKey: alice.publicKey });

    equal(shared.length, 32);
    assert(shared.equals(reverse), 'EC shared secret');

    const xAlice = generateKeyPairSync('x25519');
    const xBob = generateKeyPairSync('x25519');

    equal(xAlice.publicKey.asymmetricKeyType, 'x25519');
    equal(Object.keys(xAlice.publicKey.asymmetricKeyDetails).length, 0);
    equal(xAlice.publicKey.export({ format: 'jwk' }).crv, 'X25519');
    equal(xAlice.privateKey.export({ format: 'jwk' }).crv, 'X25519');
    equal(xAlice.publicKey.export({ type: 'spki', format: 'der' }).length, 44);
    equal(xAlice.privateKey.export({ type: 'pkcs8', format: 'der' }).length, 48);

    const xShared = diffieHellman({
        privateKey: xAlice.privateKey,
        publicKey: xBob.publicKey,
    });
    const xReverse = diffieHellman({
        privateKey: xBob.privateKey,
        publicKey: xAlice.publicKey,
    });

    equal(xShared.length, 32);
    assert(xShared.equals(xReverse), 'X25519 shared secret');

    const spki = xAlice.publicKey.export({ format: 'der', type: 'spki' });
    const lowOrderKeys = [
        '0000000000000000000000000000000000000000000000000000000000000000',
        '0100000000000000000000000000000000000000000000000000000000000000',
        'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
        '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
        'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
        'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
        'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    ];

    for (const hex of lowOrderKeys) {
        const lowOrder = createPublicKey({
            key: Buffer.concat([spki.subarray(0, 12), Buffer.from(hex, 'hex')]),
            format: 'der',
            type: 'spki',
        });

        throwsLike(() => diffieHellman({ privateKey: xAlice.privateKey, publicKey: lowOrder }), {
            name: 'Error',
            code: 'ERR_OSSL_FAILED_DURING_DERIVATION',
        });
    }

    const imported = createPrivateKey({
        key: xAlice.privateKey.export({ format: 'jwk' }),
        format: 'jwk',
    });

    assert(createPublicKey(imported).equals(xAlice.publicKey), 'X25519 JWK round trip');

    throwsLike(() => diffieHellman({ privateKey: alice.privateKey, publicKey: xBob.publicKey }), {
        name: 'Error',
        code: 'ERR_CRYPTO_INCOMPATIBLE_KEY',
    });
    throwsLike(() => diffieHellman({}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => diffieHellman({ privateKey: alice.publicKey, publicKey: bob.publicKey }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
    });

    let synchronous = true;
    const callbackSecret = await new Promise((resolve, reject) => {
        diffieHellman(
            { privateKey: alice.privateKey, publicKey: bob.publicKey },
            (error, secret) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(secret);
                }
            },
        );
        synchronous = false;
    });

    equal(synchronous, false);
    equal(callbackSecret.length, 32);
});
