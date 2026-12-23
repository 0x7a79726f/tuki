// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import crypto, {
    Certificate,
    argon2,
    argon2Sync,
    constants,
    createDiffieHellman,
    createECDH,
    createMac,
    decapsulate,
    encapsulate,
    getCipherInfo,
    getCiphers,
    getCurves,
    getDiffieHellman,
    getFips,
    getHashes,
    getMacs,
    parsePKCS12,
    prng,
    pseudoRandomBytes,
    rng,
    secureHeapUsed,
    setEngine,
    setFips,
} from 'node:crypto';

test('FIPS and secure heap accessors follow the supported no-op behavior', () => {
    equal(getFips(), 0);
    equal(crypto.fips, 0);
    equal(getFips.length, 0);
    equal(setFips(false), undefined);
    throwsLike(() => setFips(true), {
        name: 'Error',
        code: 'ERR_CRYPTO_FIPS_UNAVAILABLE',
    });
    equal(getFips(), 0);
    equal(crypto.fips, 0);
    throwsLike(
        () => {
            crypto.fips = true;
        },
        {
            name: 'Error',
            code: 'ERR_CRYPTO_FIPS_UNAVAILABLE',
        },
    );
    crypto.fips = false;
    equal(crypto.fips, 0);
    equal(setFips.length, 1);

    const heap = secureHeapUsed();

    equal(heap.total, 0);
    equal(heap.used, 0);
    assert(Number.isNaN(heap.utilization), 'utilization is NaN when total is zero');
    equal(heap.min, 2);
});

test('deprecated random aliases share randomBytes', () => {
    equal(crypto.pseudoRandomBytes, crypto.randomBytes);
    equal(crypto.prng, crypto.randomBytes);
    equal(crypto.rng, crypto.randomBytes);
    equal(pseudoRandomBytes, crypto.randomBytes);
    equal(prng, crypto.randomBytes);
    equal(rng, crypto.randomBytes);
    equal(crypto.pseudoRandomBytes(8).length, 8);
    equal(crypto.prng(4).length, 4);
    equal(crypto.rng(2).length, 2);
});

test('unsupported OpenSSL, provider and certificate creation APIs are explicit stubs', () => {
    throwsLike(() => createDiffieHellman(16), {
        name: 'Error',
        code: 'ERR_NOT_IMPLEMENTED',
    });
    throwsLike(() => getDiffieHellman('modp5'), {
        name: 'Error',
        code: 'ERR_NOT_IMPLEMENTED',
    });
    throwsLike(() => crypto.createDiffieHellmanGroup('modp5'), {
        name: 'Error',
        code: 'ERR_NOT_IMPLEMENTED',
    });
    throwsLike(() => new crypto.DiffieHellman(), {
        name: 'Error',
        code: 'ERR_NOT_IMPLEMENTED',
    });
    throwsLike(() => new crypto.DiffieHellmanGroup(), {
        name: 'Error',
        code: 'ERR_NOT_IMPLEMENTED',
    });
    throwsLike(() => setEngine('x'), {
        name: 'Error',
        code: 'ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED',
    });
    throwsLike(() => parsePKCS12(), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
    throwsLike(() => createMac(), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
    equal(typeof argon2, 'function');
    equal(typeof argon2Sync, 'function');
    throwsLike(() => encapsulate(), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
    throwsLike(() => decapsulate(), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
    equal(JSON.stringify(getMacs()), '[]');

    const certificate = new Certificate();
    const methods = ['verifySpkac', 'exportPublicKey', 'exportChallenge'];

    for (const name of methods) {
        throwsLike(() => certificate[name]('x'), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
        throwsLike(() => Certificate[name]('x'), { name: 'Error', code: 'ERR_NOT_IMPLEMENTED' });
    }
});

test('argon2 matches Node vectors and validates parameters', async () => {
    const parameters = {
        message: 'password',
        nonce: Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'),
        parallelism: 1,
        tagLength: 32,
        memory: 16,
        passes: 2,
        secret: Buffer.from('secret'),
        associatedData: Buffer.from('data'),
    };
    const expected = {
        argon2d: '028e1b6c4732992d860273962839783ab97c8e3bbfb23335f381f98e0b2ae9dd',
        argon2i: '1a5acfb29eae180872123f2ad98a11b08c98b912bf60af85a37ad48347303ef5',
        argon2id: '56656df487d1333ef4ed93f53e3a2f6985289f906b0fdcf612a467d797c301ff',
    };

    for (const [algorithm, hex] of Object.entries(expected)) {
        equal(argon2Sync(algorithm, parameters).toString('hex'), hex, algorithm);
        const value = await new Promise((resolve, reject) => {
            argon2(algorithm, parameters, (error, derived) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(derived);
                }
            });
        });

        equal(value.toString('hex'), hex, algorithm);
    }

    equal(
        argon2Sync('argon2id', {
            message: 'password',
            nonce: Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'),
            parallelism: 1,
            tagLength: 32,
            memory: 16,
            passes: 2,
        }).length,
        32,
    );
    throwsLike(() => argon2Sync('nope', parameters), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => argon2Sync('argon2id', { ...parameters, nonce: Buffer.alloc(4) }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => argon2Sync('argon2id', { ...parameters, memory: 4 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => argon2Sync('argon2id', { ...parameters, passes: 0 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => argon2Sync('argon2id', { ...parameters, message: 1 }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => argon2('argon2id', parameters, 'x'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('cipher and curve listings only contain usable algorithms', () => {
    const ciphers = getCiphers();

    assert(ciphers.length > 0, 'ciphers');
    for (const name of ciphers) {
        assert(getCipherInfo(name) !== undefined, name);
    }

    equal(
        JSON.stringify(getCurves().slice().sort()),
        JSON.stringify(['prime256v1', 'secp384r1', 'secp521r1']),
    );

    for (const name of getHashes()) {
        equal(typeof name, 'string');
    }

    equal(typeof constants.RSA_PKCS1_OAEP_PADDING, 'number');
    equal(typeof createECDH, 'function');
});
