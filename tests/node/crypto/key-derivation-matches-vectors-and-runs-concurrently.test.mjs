// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import {
    createSecretKey,
    generateKeyPairSync,
    hkdf,
    hkdfSync,
    pbkdf2,
    pbkdf2Sync,
    scrypt,
    scryptSync,
    webcrypto,
} from 'node:crypto';

test('key derivation matches vectors and runs concurrently', async () => {
    function promisify(operation) {
        return (...args) => {
            return new Promise((resolve, reject) => {
                operation(...args, (error, value) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve(value);
                    }
                });
            });
        };
    }

    // RFC 6070 and RFC 7914.
    equal(
        pbkdf2Sync('password', 'salt', 2, 20, 'sha1').toString('hex'),
        'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957',
    );
    equal(
        pbkdf2Sync('passwd', 'salt', 1, 64, 'sha256').toString('hex'),
        '55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc' +
            '49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783',
    );

    const scryptVector =
        '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442' +
        'fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906';

    equal(scryptSync('', '', 64, { N: 16, r: 1, p: 1 }).toString('hex'), scryptVector);
    equal(
        scryptSync('', '', 64, { cost: 16, blockSize: 1, parallelization: 1 }).toString('hex'),
        scryptVector,
    );
    equal(scryptSync('p', 's', 0).length, 0);

    throwsLike(() => pbkdf2Sync('p', 's', 1, 0, 'sha1'), {
        name: 'Error',
        message: 'Deriving bits failed',
    });
    throwsLike(() => pbkdf2Sync('p', 's', 0, 1, 'sha1'), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => pbkdf2Sync('p', 's', 1, 1, 'nope'), {
        code: 'ERR_CRYPTO_INVALID_DIGEST',
    });
    throwsLike(() => pbkdf2Sync('p', 's', 1, 1), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => pbkdf2('p', 's', 1, 1, 'sha1'), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => scryptSync('p', 's', 16, { N: 3 }), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS',
        message: 'Invalid scrypt params',
    });
    throwsLike(() => scryptSync('p', 's', 16, { N: 2 ** 20 }), {
        code: 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS',
        message: 'Invalid scrypt params: memory limit exceeded',
    });
    throwsLike(() => scryptSync('p', 's', 16, { N: 16, cost: 16 }), {
        name: 'TypeError',
        code: 'ERR_INCOMPATIBLE_OPTION_PAIR',
    });
    throwsLike(() => scrypt('p', 's', 16, {}), { code: 'ERR_INVALID_ARG_TYPE' });

    const derivePbkdf2 = promisify(pbkdf2);
    const deriveScrypt = promisify(scrypt);
    const results = await Promise.all([
        derivePbkdf2('password', 'salt', 2, 20, 'sha1'),
        deriveScrypt('', '', 64, { N: 16, r: 1, p: 1 }),
        deriveScrypt('password', 'salt', 32),
        derivePbkdf2('password', 'salt', 4096, 32, 'sha512'),
        deriveScrypt('password', 'salt', 32),
    ]);

    equal(results[0].toString('hex'), 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957');
    equal(results[1].toString('hex'), scryptVector);
    equal(results[2].toString('hex'), scryptSync('password', 'salt', 32).toString('hex'));
    equal(results[2].toString('hex'), results[4].toString('hex'));
    equal(
        results[3].toString('hex'),
        pbkdf2Sync('password', 'salt', 4096, 32, 'sha512').toString('hex'),
    );

    const zeroLength = await new Promise((resolve) => {
        pbkdf2('p', 's', 1, 0, 'sha1', (error) => resolve(error));
    });

    equal(zeroLength.message, 'Deriving bits failed');

    // Inputs are copied before the work starts.
    const password = Buffer.from('password');
    const pending = derivePbkdf2(password, 'salt', 2, 20, 'sha1');

    password.fill(0);
    equal((await pending).toString('hex'), 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957');

    // RFC 5869 test cases 1 and 3.
    const hkdfIkm = Buffer.alloc(22, 0x0b);
    const hkdfSalt = Buffer.from('000102030405060708090a0b0c', 'hex');
    const hkdfInfo = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex');
    const hkdfExpected =
        '3cb25f25faacd57a90434f64d0362f2a' +
        '2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
        '34007208d5b887185865';

    equal(
        Buffer.from(hkdfSync('sha256', hkdfIkm, hkdfSalt, hkdfInfo, 42)).toString('hex'),
        hkdfExpected,
    );
    equal(
        Buffer.from(hkdfSync('sha-256', hkdfIkm, hkdfSalt, hkdfInfo, 42)).toString('hex'),
        hkdfExpected,
    );
    equal(
        Buffer.from(hkdfSync('sha256', hkdfIkm, Buffer.alloc(0), Buffer.alloc(0), 42)).toString(
            'hex',
        ),
        '8da4e775a563c18f715f802a063c5a31' +
            'b8a11f5c5ee1879ec3454e5f3c738d2d' +
            '9d201395faa4b61a96c8',
    );
    equal(
        Buffer.from(hkdfSync('md5', 'key', 'salt', 'info', 16)).toString('hex'),
        'edd053d0030729baf813c1e0f0e9941d',
    );

    const deriveHkdf = promisify(hkdf);
    const [asyncHkdf, asyncMd5, asyncRepeat] = await Promise.all([
        deriveHkdf('sha256', hkdfIkm, hkdfSalt, hkdfInfo, 42),
        deriveHkdf('md5', 'key', 'salt', 'info', 16),
        deriveHkdf('sha256', hkdfIkm, hkdfSalt, hkdfInfo, 42),
    ]);

    assert(asyncHkdf instanceof ArrayBuffer, 'hkdf callback returns an ArrayBuffer');
    equal(Buffer.from(asyncHkdf).toString('hex'), hkdfExpected);
    equal(Buffer.from(asyncRepeat).toString('hex'), hkdfExpected);
    equal(Buffer.from(asyncMd5).toString('hex'), 'edd053d0030729baf813c1e0f0e9941d');

    equal(
        Buffer.from(
            hkdfSync('sha256', createSecretKey(Buffer.from('key')), 'salt', 'info', 16),
        ).toString('hex'),
        Buffer.from(hkdfSync('sha256', 'key', 'salt', 'info', 16)).toString('hex'),
    );

    const { privateKey } = generateKeyPairSync('ed25519');
    const cryptoKey = await webcrypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
    ]);

    throwsLike(() => hkdfSync('sha256', privateKey, 'salt', 'info', 16), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
    });
    throwsLike(() => hkdfSync('sha256', cryptoKey, 'salt', 'info', 16), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });

    throwsLike(() => hkdfSync('sha256', 'k', 's', 'i', 0), {
        name: 'Error',
        message: 'Deriving bits failed',
    });
    throwsLike(() => hkdfSync('sha256', 'k', 's', 'i', 255 * 32 + 1), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
        message: 'Invalid key length',
    });
    throwsLike(() => hkdfSync('nope', 'k', 's', 'i', 16), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_DIGEST',
        message: 'Invalid digest: nope',
    });
    throwsLike(() => hkdfSync('sha256', 'k', 's', 'i'.repeat(1025), 16), {
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => hkdfSync('sha256', 1, 's', 'i', 16), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hkdfSync('sha256', 'k', 1, 'i', 16), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hkdfSync('sha256', 'k', 's', 1, 16), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => hkdfSync('sha256', 'k', 's', 'i', 1.5), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => hkdf('sha256', 'k', 's', 'i', 16), { code: 'ERR_INVALID_ARG_TYPE' });

    const zeroLengthHkdf = await new Promise((resolve) => {
        hkdf('sha256', 'k', 's', 'i', 0, (error) => resolve(error));
    });

    equal(zeroLengthHkdf.message, 'Deriving bits failed');

    throwsLike(() => hkdf('nope', 'key', 'salt', 'info', 16), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hkdf('sha256', 'key', 'salt', 'info', 255 * 32 + 1), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hkdf('sha256', 'key', 'salt', 'info', 0), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => hkdf('nope', 'key', 'salt', 'info', 16, 1), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });

    // Async inputs are copied before hkdf() returns.
    const mutableKey = Buffer.from('key');
    const mutableSalt = Buffer.from('salt');
    const mutableInfo = Buffer.from('info');
    const expectedSha = Buffer.from(
        hkdfSync('sha256', mutableKey, mutableSalt, mutableInfo, 16),
    ).toString('hex');
    const pendingMd5 = deriveHkdf('md5', mutableKey, mutableSalt, mutableInfo, 16);
    const pendingSha = deriveHkdf('sha256', mutableKey, mutableSalt, mutableInfo, 16);

    mutableKey.fill(0);
    mutableSalt.fill(0);
    mutableInfo.fill(0);
    equal(Buffer.from(await pendingMd5).toString('hex'), 'edd053d0030729baf813c1e0f0e9941d');
    equal(Buffer.from(await pendingSha).toString('hex'), expectedSha);
});
