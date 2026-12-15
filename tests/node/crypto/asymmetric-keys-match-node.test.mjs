import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import crypto, {
    constants,
    createPrivateKey,
    createPublicKey,
    createSign,
    createVerify,
    generateKeyPair,
    generateKeyPairSync,
    privateDecrypt,
    publicEncrypt,
    sign,
    verify,
} from 'node:crypto';
import { inspect, promisify, types } from 'node:util';
import {
    ecPublicJwk,
    ecSec1PrivateKeyPem,
    ed25519PrivateKeyPem,
    ed25519Signature,
    rsaPrivateKeyPem,
    rsaSha256Signature,
} from './fixtures/asymmetric-keys.mjs';

const data = Buffer.from('tuki');

test('deterministic signatures match OpenSSL byte for byte', () => {
    const rsaKey = createPrivateKey(rsaPrivateKeyPem);
    const edKey = createPrivateKey(ed25519PrivateKeyPem);

    equal(sign('sha256', data, rsaKey).toString('hex'), rsaSha256Signature);
    equal(sign(null, data, edKey).toString('hex'), ed25519Signature);
    assert(verify('sha256', data, createPublicKey(rsaKey), Buffer.from(rsaSha256Signature, 'hex')));
    assert(verify(null, data, createPublicKey(edKey), Buffer.from(ed25519Signature, 'hex')));
});

test('keys re-export to the PEM text they were read from', () => {
    equal(
        createPrivateKey(rsaPrivateKeyPem).export({ type: 'pkcs8', format: 'pem' }),
        rsaPrivateKeyPem,
    );
    equal(
        createPrivateKey(ed25519PrivateKeyPem).export({ type: 'pkcs8', format: 'pem' }),
        ed25519PrivateKeyPem,
    );
    equal(
        createPrivateKey(ecSec1PrivateKeyPem).export({ type: 'sec1', format: 'pem' }),
        ecSec1PrivateKeyPem,
    );

    const ecPublic = createPublicKey(createPrivateKey(ecSec1PrivateKeyPem));

    equal(JSON.stringify(ecPublic.export({ format: 'jwk' })), JSON.stringify(ecPublicJwk));
    assert(createPublicKey({ key: ecPublicJwk, format: 'jwk' }).equals(ecPublic), 'JWK import');
});

test('key objects describe their type and details', () => {
    const rsa = createPrivateKey(rsaPrivateKeyPem);
    const ec = createPrivateKey(ecSec1PrivateKeyPem);
    const ed = createPublicKey(ed25519PrivateKeyPem);

    equal(inspect(rsa), 'PrivateKeyObject [KeyObject] {}');
    equal(inspect(ed), 'PublicKeyObject [KeyObject] {}');
    equal(rsa.type, 'private');
    equal(ed.type, 'public');
    equal(rsa.asymmetricKeyType, 'rsa');
    equal(ec.asymmetricKeyType, 'ec');
    equal(ed.asymmetricKeyType, 'ed25519');
    equal(rsa.asymmetricKeyDetails.modulusLength, 1024);
    equal(rsa.asymmetricKeyDetails.publicExponent, 65537n);
    equal(ec.asymmetricKeyDetails.namedCurve, 'prime256v1');
    equal(Object.keys(ed.asymmetricKeyDetails).length, 0);
    assert(types.isKeyObject(rsa), 'util.types.isKeyObject');
    assert(rsa.equals(createPrivateKey(rsaPrivateKeyPem)), 'equal keys');
    assert(!rsa.equals(createPublicKey(rsa)), 'public and private keys differ');
});

test('every encoding round trips for generated keys', () => {
    const pairs = [
        [
            generateKeyPairSync('rsa', { modulusLength: 1024 }),
            ['pkcs8', 'pkcs1'],
            ['spki', 'pkcs1'],
        ],
        [generateKeyPairSync('ec', { namedCurve: 'P-384' }), ['pkcs8', 'sec1'], ['spki']],
        [generateKeyPairSync('ed25519'), ['pkcs8'], ['spki']],
    ];

    for (const [{ publicKey, privateKey }, privateTypes, publicTypes] of pairs) {
        for (const type of privateTypes) {
            const der = privateKey.export({ type, format: 'der' });

            assert(createPrivateKey({ key: der, format: 'der', type }).equals(privateKey), type);
        }

        for (const type of publicTypes) {
            const pem = publicKey.export({ type, format: 'pem' });

            assert(createPublicKey(pem).equals(publicKey), type);
        }

        const jwk = privateKey.export({ format: 'jwk' });

        assert(createPrivateKey({ key: jwk, format: 'jwk' }).equals(privateKey), 'jwk');
    }
});

test('signatures verify with each padding and encoding', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pss = { padding: constants.RSA_PKCS1_PSS_PADDING };

    const pssSignature = sign('sha256', data, { key: rsa.privateKey, ...pss });

    assert(verify('sha256', data, { key: rsa.publicKey, ...pss }, pssSignature), 'PSS');
    assert(!verify('sha256', data, rsa.publicKey, pssSignature), 'PSS is not PKCS#1 v1.5');

    const p1363 = { dsaEncoding: 'ieee-p1363' };
    const ecSignature = sign('sha256', data, { key: ec.privateKey, ...p1363 });

    equal(ecSignature.length, 64);
    assert(verify('sha256', data, { key: ec.publicKey, ...p1363 }, ecSignature), 'P1363');
    assert(verify('sha256', data, ec.privateKey, sign('sha256', data, ec.privateKey)), 'DER');
    assert(
        !verify('sha256', Buffer.from('other'), ec.publicKey, sign('sha256', data, ec.privateKey)),
    );
    assert(!verify('sha256', data, rsa.publicKey, Buffer.alloc(5)), 'malformed signature');

    const signer = createSign('RSA-SHA256').update('tu').update('ki');
    const signature = signer.sign(rsa.privateKey, 'base64');

    assert(createVerify('sha256').update(data).verify(rsa.publicKey, signature, 'base64'));
    throwsLike(() => signer.sign(rsa.privateKey), { code: 'ERR_CRYPTO_INVALID_STATE' });
});

test('RSA encryption round trips with OAEP and PKCS#1 v1.5 padding', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const oaep = publicEncrypt(publicKey, data);

    equal(oaep.length, 128);
    equal(privateDecrypt(privateKey, oaep).toString(), 'tuki');

    const sha256 = { oaepHash: 'sha256', oaepLabel: Buffer.from('label') };
    const labelled = publicEncrypt({ key: publicKey, ...sha256 }, data);

    equal(privateDecrypt({ key: privateKey, ...sha256 }, labelled).toString(), 'tuki');

    const pkcs1 = { padding: constants.RSA_PKCS1_PADDING };
    const legacy = publicEncrypt({ key: publicKey, ...pkcs1 }, data);

    equal(privateDecrypt({ key: privateKey, ...pkcs1 }, legacy).toString(), 'tuki');
});

test('generated key pairs can be encoded and promisified', async () => {
    const encoded = generateKeyPairSync('ec', {
        namedCurve: 'P-256',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { format: 'jwk' },
    });

    assert(encoded.publicKey.startsWith('-----BEGIN PUBLIC KEY-----\n'), 'PEM public key');
    equal(encoded.privateKey.crv, 'P-256');

    const { publicKey, privateKey } = await promisify(generateKeyPair)('ed25519');

    equal(publicKey.type, 'public');
    equal(privateKey.type, 'private');

    const fromCallback = await new Promise((resolve, reject) => {
        generateKeyPair('rsa', { modulusLength: 1024 }, (error, publicKey, privateKey) => {
            if (error) {
                reject(error);
            } else {
                resolve([publicKey.type, privateKey.asymmetricKeyDetails.modulusLength]);
            }
        });
    });

    equal(fromCallback.join(','), 'public,1024');
});

test('key APIs reject invalid input like Node', () => {
    const rsa = createPrivateKey(rsaPrivateKeyPem);
    const ec = createPrivateKey(ecSec1PrivateKeyPem);
    const ed = createPrivateKey(ed25519PrivateKeyPem);

    throwsLike(() => createPublicKey('not a key'), { code: 'ERR_OSSL_UNSUPPORTED' });
    throwsLike(
        () => createPrivateKey(createPublicKey(rsa).export({ type: 'spki', format: 'pem' })),
        {
            code: 'ERR_OSSL_UNSUPPORTED',
        },
    );
    throwsLike(() => createPrivateKey(rsa), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => createPublicKey(createPublicKey(rsa)), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
    });
    throwsLike(() => createPublicKey({ key: 'x', format: 'der' }), {
        name: 'TypeError',
        message: "The property 'key.type' is invalid. Received undefined",
    });
    throwsLike(() => createPublicKey({ key: { kty: 'RSA' }, format: 'jwk' }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_JWK',
    });
    throwsLike(() => sign('sha256', data, createPublicKey(rsa)), {
        name: 'TypeError',
        message: 'Invalid key object type public, expected private.',
    });
    throwsLike(() => sign('nope', data, rsa), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_DIGEST',
    });
    throwsLike(() => sign('sha256', data, ed), { code: 'ERR_OSSL_INVALID_DIGEST' });
    throwsLike(() => sign('sha256', data, { key: ec, dsaEncoding: 'raw' }), {
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => createPublicKey(ec).export({ type: 'pkcs1', format: 'pem' }), {
        code: 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS',
        message: 'The selected key encoding pkcs1 can only be used for RSA keys.',
    });
    throwsLike(() => rsa.export({ type: 'sec1', format: 'pem' }), {
        code: 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS',
    });
    throwsLike(() => rsa.export({ type: 'pkcs8', format: 'xml' }), {
        message: "The property 'options.format' is invalid. Received 'xml'",
    });
    throwsLike(() => generateKeyPairSync('ec', { namedCurve: 'nope' }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_CURVE',
    });
    throwsLike(() => generateKeyPairSync('rsa', {}), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => generateKeyPairSync('foo', {}), { code: 'ERR_INVALID_ARG_VALUE' });

    for (const curve of ['prime256v1', 'secp384r1', 'secp521r1']) {
        assert(crypto.getCurves().includes(curve), curve);
    }
});
