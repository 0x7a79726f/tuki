// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import { pbkdf2, pbkdf2Sync, scrypt, scryptSync } from 'node:crypto';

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
});
