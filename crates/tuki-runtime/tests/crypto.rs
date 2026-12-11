#![cfg(feature = "crypto")]

use std::time::Duration;

use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }

    function equal(actual, expected) {
        if (!Object.is(actual, expected)) {
            throw new Error(`${String(actual)} !== ${String(expected)}`);
        }
    }
"#;

// Rejection and exception checks shared by the scripts below.
const HELPERS: &str = r#"
    function throwsLike(operation, expected) {
        try {
            operation();
        } catch (error) {
            for (const key of Object.keys(expected)) {
                if (error[key] !== expected[key]) {
                    throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
                }
            }

            return;
        }

        throw new Error('Expected an exception');
    }

    async function rejectsLike(promise, expected) {
        try {
            await promise;
        } catch (error) {
            for (const key of Object.keys(expected)) {
                if (error[key] !== expected[key]) {
                    throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
                }
            }

            return;
        }

        throw new Error('Expected a rejection');
    }

    // TextEncoder belongs to the encoding extension, which crypto-only runtimes lack.
    function ascii(text) {
        return Uint8Array.from(text, (character) => character.charCodeAt(0));
    }

    function hex(buffer) {
        return Array.from(new Uint8Array(buffer), (byte) => {
            return byte.toString(16).padStart(2, '0');
        }).join('');
    }
"#;

async fn run_standard(source: &str) {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(&mut runtime, source).await;
}

async fn execute(runtime: &mut Tuki, source: &str) {
    tokio::time::timeout(
        Duration::from_secs(10),
        runtime.execute_main(&format!("{ASSERT}\n{HELPERS}\n{source}"), None),
    )
    .await
    .expect("Runtime failed to terminate")
    .unwrap();
}

#[cfg(feature = "node")]
#[tokio::test]
async fn hashes_and_hmacs_match_published_vectors() {
    run_standard(
        r#"
        import crypto, { createHash, createHmac, getHashes, Hash } from 'node:crypto';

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

        const incremental = createHash('sha256').update('a').update(new Uint8Array([98, 99]));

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

        equal(
            hmac.digest('hex'),
            'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
        );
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
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn random_apis_validate_ranges_and_fill_view_bounds() {
    run_standard(
        r#"
        import {
            getRandomValues,
            randomBytes,
            randomFill,
            randomFillSync,
            randomInt,
            randomUUID,
        } from 'node:crypto';

        const bytes = randomBytes(32);

        assert(Buffer.isBuffer(bytes), 'randomBytes() returns a Buffer');
        equal(bytes.length, 32);
        equal(randomBytes(0).length, 0);
        throwsLike(() => randomBytes(-1), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
        throwsLike(() => randomBytes('1'), { code: 'ERR_INVALID_ARG_TYPE' });
        throwsLike(() => randomBytes(1, 'x'), { code: 'ERR_INVALID_ARG_TYPE' });

        const asyncBytes = await new Promise((resolve, reject) => {
            randomBytes(64 * 1024, (error, value) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(value);
                }
            });
        });

        equal(asyncBytes.length, 64 * 1024);

        const backing = new Uint8Array(16);
        const view = new Uint8Array(backing.buffer, 4, 8);

        randomFillSync(view, 2, 4);

        for (const index of [0, 1, 2, 3, 4, 5, 14, 15]) {
            equal(backing[index], 0);
        }

        const words = new Uint32Array(4);

        throwsLike(() => randomFillSync(words, 5), { code: 'ERR_OUT_OF_RANGE' });
        throwsLike(() => randomFillSync(words, 1, 4), { code: 'ERR_OUT_OF_RANGE' });
        throwsLike(() => randomFillSync('x'), { code: 'ERR_INVALID_ARG_TYPE' });
        equal(randomFillSync(words, 4), words);

        const filled = await new Promise((resolve, reject) => {
            randomFill(new ArrayBuffer(8), 2, (error, value) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(value);
                }
            });
        });

        equal(filled.byteLength, 8);
        throwsLike(() => randomFill(new Uint8Array(1)), { code: 'ERR_INVALID_ARG_TYPE' });

        for (let index = 0; index < 200; index++) {
            const value = randomInt(-3, 4);

            assert(Number.isInteger(value) && value >= -3 && value < 4, `randomInt ${value}`);
        }

        equal(randomInt(1), 0);
        throwsLike(() => randomInt(1, 1), { code: 'ERR_OUT_OF_RANGE' });
        throwsLike(() => randomInt(0, 2 ** 48), { code: 'ERR_OUT_OF_RANGE' });
        throwsLike(() => randomInt(0.5), { code: 'ERR_INVALID_ARG_TYPE' });

        const order = [];

        randomInt(10, (error, value) => {
            order.push(`callback:${error}:${typeof value}`);
        });
        order.push('sync');
        await null;
        await new Promise((resolve) => process.nextTick(resolve));
        equal(order.join(','), 'sync,callback:undefined:number');

        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

        assert(uuid.test(randomUUID()), 'UUID format');
        assert(uuid.test(randomUUID({ disableEntropyCache: true })), 'UUID option');
        throwsLike(() => randomUUID(1), { code: 'ERR_INVALID_ARG_TYPE' });
        throwsLike(() => randomUUID({ disableEntropyCache: 1 }), {
            code: 'ERR_INVALID_ARG_TYPE',
        });

        const array = new Int32Array(4);

        equal(getRandomValues(array), array);
        equal(getRandomValues.call(undefined, new Uint8Array(1)).length, 1);
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn timing_safe_equal_requires_equal_lengths() {
    run_standard(
        r#"
        import { timingSafeEqual } from 'node:crypto';

        assert(timingSafeEqual(Buffer.from('abc'), ascii('abc')), 'equal');
        assert(!timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3])), 'different');
        assert(timingSafeEqual(new Uint16Array([1]), new Uint8Array([1, 0]).buffer), 'views');

        throwsLike(() => timingSafeEqual(new Uint8Array(1), new Uint8Array(2)), {
            name: 'RangeError',
            code: 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH',
        });
        throwsLike(() => timingSafeEqual('a', 'a'), {
            name: 'TypeError',
            code: 'ERR_INVALID_ARG_TYPE',
        });
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn key_derivation_matches_vectors_and_runs_concurrently() {
    run_standard(
        r#"
        import { pbkdf2, pbkdf2Sync, scrypt, scryptSync } from 'node:crypto';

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
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn unawaited_callbacks_keep_the_runtime_alive() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        const crypto = await import('node:crypto');

        crypto.scrypt('password', 'salt', 16, (error, key) => {
            globalThis.scryptKey = key.toString('hex');
        });
        crypto.pbkdf2('password', 'salt', 2, 20, 'sha1', (error, key) => {
            globalThis.pbkdf2Key = key.toString('hex');

            crypto.randomBytes(16 * 1024 + 1, (error, bytes) => {
                globalThis.nestedLength = bytes.length;
            });
        });
        crypto.subtle.digest('SHA-1', new Uint8Array(32 * 1024)).then((digest) => {
            globalThis.digestLength = digest.byteLength;
        });
    "#,
    )
    .await;

    execute(
        &mut runtime,
        r#"
        assert(scryptKey.length === 32, 'scrypt callback ran');
        assert(pbkdf2Key === 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957', 'pbkdf2 callback ran');
        assert(nestedLength === 16 * 1024 + 1, 'nested callback ran');
        assert(digestLength === 20, 'digest settled');
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn global_crypto_matches_node_descriptors_and_identities() {
    run_standard(
        r#"
        import nodeCrypto, { getRandomValues, subtle, webcrypto } from 'node:crypto';
        import bare from 'crypto';
        import { createRequire } from 'node:module';

        // Inline entrypoints have no file identity, so require() resolves from the cwd.
        const require = createRequire(`${process.cwd()}/`);
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

        equal(descriptor.get.name, 'get crypto');
        equal(descriptor.set, undefined);
        equal(descriptor.enumerable, true);
        equal(descriptor.configurable, true);

        for (const name of ['Crypto', 'CryptoKey', 'SubtleCrypto']) {
            const constructor = Object.getOwnPropertyDescriptor(globalThis, name);

            equal(constructor.writable, true);
            equal(constructor.enumerable, false);
            equal(constructor.configurable, true);
        }

        equal(crypto, webcrypto);
        equal(crypto.subtle, subtle);
        equal(bare, nodeCrypto);
        equal(require('crypto'), require('node:crypto'));
        equal(require('crypto').webcrypto, crypto);
        assert(getRandomValues !== crypto.getRandomValues, 'separate functions');
        assert(crypto instanceof Crypto && subtle instanceof SubtleCrypto, 'instances');
        equal(Object.prototype.toString.call(crypto), '[object Crypto]');
        equal(Object.prototype.toString.call(subtle), '[object SubtleCrypto]');
    "#,
    )
    .await;
}

#[tokio::test]
async fn web_crypto_random_values_follow_the_specification() {
    run_standard(
        r#"
        const array = new Uint16Array(8);

        equal(crypto.getRandomValues(array), array);
        equal(crypto.getRandomValues(new Uint8Array(65536)).length, 65536);
        equal(crypto.getRandomValues(new BigInt64Array(2)).length, 2);

        throwsLike(() => crypto.getRandomValues(new Uint8Array(65537)), {
            name: 'QuotaExceededError',
            code: 22,
        });
        throwsLike(() => crypto.getRandomValues(new Float32Array(1)), {
            name: 'TypeMismatchError',
            code: 17,
        });
        throwsLike(() => crypto.getRandomValues(new DataView(new ArrayBuffer(1))), {
            name: 'TypeMismatchError',
        });
        throwsLike(() => crypto.getRandomValues(new ArrayBuffer(1)), { name: 'TypeError' });
        throwsLike(() => crypto.getRandomValues(), { name: 'TypeError' });
        throwsLike(() => Crypto.prototype.getRandomValues.call({}, new Uint8Array(1)), {
            name: 'TypeError',
        });
        throwsLike(() => new Crypto(), { name: 'TypeError' });

        const resizable = new ArrayBuffer(4, { maxByteLength: 8 });

        throwsLike(() => crypto.getRandomValues(new Uint8Array(resizable)), {
            name: 'TypeError',
        });

        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

        assert(uuid.test(crypto.randomUUID()), 'UUID format');
    "#,
    )
    .await;
}

#[tokio::test]
async fn subtle_digest_and_hmac_keys_follow_the_specification() {
    run_standard(
        r#"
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

        const generated = await crypto.subtle.generateKey(
            { name: 'HMAC', hash: 'SHA-256' },
            true,
            ['verify', 'sign', 'sign'],
        );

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

        equal(
            hex(signature),
            '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
        );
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
    "#,
    )
    .await;
}

#[tokio::test]
async fn web_crypto_ignores_mutated_intrinsics() {
    run_standard(
        r#"
        const key = await crypto.subtle.generateKey(
            { name: 'HMAC', hash: 'SHA-1' },
            true,
            ['sign'],
        );
        const data = new Uint8Array([1, 2, 3]);

        Array.prototype[Symbol.iterator] = function () {
            throw new Error('array iterator used');
        };
        Promise.prototype.then = function () {
            throw new Error('then used');
        };
        Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 1024 });
        Object.defineProperty(typedArrayPrototype(), 'buffer', {
            get: () => new ArrayBuffer(1),
        });
        Uint8Array.prototype.set = function () {
            throw new Error('set used');
        };
        DOMException.prototype.constructor = null;
        JSON.stringify = () => '';

        function typedArrayPrototype() {
            return Object.getPrototypeOf(Uint8Array.prototype);
        }

        const signature = await crypto.subtle.sign('HMAC', key, data);
        const digest = await crypto.subtle.digest('SHA-256', data);
        const jwk = await crypto.subtle.exportKey('jwk', key);

        equal(signature.byteLength, 20);
        equal(digest.byteLength, 32);
        equal(jwk.kty, 'oct');
        equal(crypto.getRandomValues(new Uint8Array(4)).length, 4);
    "#,
    )
    .await;
}

#[tokio::test]
async fn runtimes_keep_independent_crypto_objects() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();

    execute(
        &mut first,
        r#"
        crypto.marker = 1;
        Crypto.prototype.extra = 2;
        globalThis.firstKey = await crypto.subtle.generateKey(
            { name: 'HMAC', hash: 'SHA-256' },
            true,
            ['sign'],
        );
    "#,
    )
    .await;

    execute(
        &mut second,
        r#"
        assert(crypto.marker === undefined, 'instance state leaked');
        assert(Crypto.prototype.extra === undefined, 'prototype state leaked');
        assert(!('firstKey' in globalThis), 'global leaked');
    "#,
    )
    .await;

    execute(
        &mut first,
        r#"
        const signature = await crypto.subtle.sign('HMAC', firstKey, new Uint8Array(1));

        assert(signature.byteLength === 32 && crypto.marker === 1, 'first runtime kept state');
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn cancelled_execution_ignores_pending_key_derivation() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let cancelled = tokio::time::timeout(
        Duration::from_millis(20),
        runtime.execute_main(
            r#"
            const crypto = await import('node:crypto');

            for (let index = 0; index < 8; index++) {
                crypto.scrypt('password', 'salt', 32, { N: 2 ** 14 }, () => {
                    throw new Error('stale scrypt completion');
                });
            }

            crypto.subtle.digest('SHA-256', new Uint8Array(1 << 20)).then(() => {
                globalThis.stale = true;
            });
            await new Promise(() => {});
        "#,
            None,
        ),
    )
    .await;

    assert!(cancelled.is_err());

    execute(
        &mut runtime,
        r#"
        const { pbkdf2Sync, scryptSync } = await import('node:crypto');
        const digest = await crypto.subtle.digest('SHA-1', new Uint8Array(0));

        assert(digest.byteLength === 20, 'runtime remains usable');
        assert(globalThis.stale === undefined, 'stale completion ran');
        assert(scryptSync('', '', 4, { N: 16, r: 1, p: 1 }).length === 4, 'scrypt');
        assert(pbkdf2Sync('p', 's', 1, 4, 'sha1').length === 4, 'pbkdf2');
    "#,
    )
    .await;

    drop(runtime);

    // Dropping a runtime with blocking work in flight must not affect other runtimes.
    let mut dropped = tuki_runtime::builder().build().unwrap();
    let _ = tokio::time::timeout(
        Duration::from_millis(10),
        dropped.execute_main(
            r#"
            const crypto = await import('node:crypto');

            crypto.scrypt('password', 'salt', 32, () => {});
            await new Promise(() => {});
        "#,
            None,
        ),
    )
    .await;

    drop(dropped);

    let mut fresh = tuki_runtime::builder().build().unwrap();

    execute(
        &mut fresh,
        "assert((await crypto.subtle.digest('SHA-1', new Uint8Array(1))).byteLength === 20);",
    )
    .await;
}

#[tokio::test]
async fn web_crypto_works_without_node_extensions() {
    let mut runtime = Tuki::builder()
        .extension(tuki_crypto::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        assert(!('Buffer' in globalThis) && !('process' in globalThis), 'node globals');

        const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-384' }, false, [
            'sign',
            'verify',
        ]);
        const data = new Uint8Array([1, 2, 3]);
        const signature = await crypto.subtle.sign('HMAC', key, data);

        assert(signature.byteLength === 48, 'signature length');
        assert(await crypto.subtle.verify('HMAC', key, signature, data), 'verifies');
        assert(crypto.getRandomValues(new Uint8Array(2)).length === 2, 'random values');

        let missing = false;

        try {
            await import('node:crypto');
        } catch {
            missing = true;
        }

        assert(missing, 'node:crypto is not installed');

        let denied = false;

        try {
            await import('tuki:crypto/ops');
        } catch {
            denied = true;
        }

        assert(denied, 'native ops are private');
    "#,
    )
    .await;
}

const ALGORITHMS: &str = "tuki:crypto/algorithms";
const RANDOM: &str = "tuki:crypto/random";
const WEBIDL: &str = "tuki:crypto/webidl";

fn crypto_runtimes() -> Vec<(&'static str, Tuki)> {
    let crypto_only = Tuki::builder()
        .extension(tuki_crypto::init())
        .build()
        .unwrap();

    vec![
        ("crypto-only", crypto_only),
        ("standard", tuki_runtime::builder().build().unwrap()),
    ]
}

#[tokio::test]
async fn web_crypto_compiles_its_implementation_on_first_use() {
    for (name, mut runtime) in crypto_runtimes() {
        execute(
            &mut runtime,
            r#"
            assert(typeof crypto.randomUUID() === 'string', 'randomUUID');
            assert(crypto.subtle instanceof SubtleCrypto, 'subtle');
        "#,
        )
        .await;

        assert!(runtime.builtin_declared("tuki:crypto/interfaces"), "{name}");
        assert!(!runtime.builtin_declared(ALGORITHMS), "{name}");
        assert!(!runtime.builtin_declared(RANDOM), "{name}");
        assert!(!runtime.builtin_declared(WEBIDL), "{name}");

        execute(
            &mut runtime,
            "assert(crypto.getRandomValues(new Uint8Array(4)).length === 4);",
        )
        .await;

        assert!(runtime.builtin_declared(RANDOM), "{name}");
        assert!(runtime.builtin_declared(WEBIDL), "{name}");
        assert!(!runtime.builtin_declared(ALGORITHMS), "{name}");

        execute(
            &mut runtime,
            r#"
            const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(0));

            assert(hex(digest).startsWith('e3b0c442'), 'digest');
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[cfg(feature = "node")]
#[tokio::test]
async fn importing_node_crypto_does_not_compile_web_crypto_algorithms() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        import nodeCrypto, { webcrypto, subtle } from 'node:crypto';

        assert(webcrypto === globalThis.crypto, 'webcrypto identity');
        assert(subtle === globalThis.crypto.subtle, 'subtle identity');
        assert(nodeCrypto.webcrypto === webcrypto, 'default export identity');
        assert(nodeCrypto.createHash('sha256').update('a').digest('hex').length === 64);
    "#,
    )
    .await;

    assert!(!runtime.builtin_declared(ALGORITHMS));
}

#[tokio::test]
async fn first_calls_keep_exceptions_and_rejections() {
    for (name, mut runtime) in crypto_runtimes() {
        // Every check below is the first call of its kind in a fresh runtime.
        execute(
            &mut runtime,
            r#"
            throwsLike(() => crypto.getRandomValues(), { name: 'TypeError' });

            const invalidReceiver = SubtleCrypto.prototype.digest.call({}, 'SHA-256', ascii(''));

            assert(invalidReceiver instanceof Promise, 'brand check returns a promise');
            await rejectsLike(invalidReceiver, { name: 'TypeError' });

            const missing = crypto.subtle.digest();

            assert(missing instanceof Promise, 'argument count check returns a promise');
            await rejectsLike(missing, { name: 'TypeError' });

            await rejectsLike(crypto.subtle.digest('MD5', ascii('')), {
                name: 'NotSupportedError',
            });
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[tokio::test]
async fn first_calls_read_dictionaries_in_the_same_order_as_later_calls() {
    for (name, mut runtime) in crypto_runtimes() {
        execute(
            &mut runtime,
            r#"
            const accesses = [];

            function recorded(values) {
                return new Proxy(values, {
                    get(target, key, receiver) {
                        accesses.push(String(key));

                        return Reflect.get(target, key, receiver);
                    },
                });
            }

            const first = crypto.subtle.importKey(
                'raw',
                ascii('key'),
                recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
                true,
                ['sign'],
            );
            const firstAccesses = accesses.splice(0);

            await first;

            const second = crypto.subtle.importKey(
                'raw',
                ascii('key'),
                recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
                true,
                ['sign'],
            );

            await second;

            assert(firstAccesses.length > 0, 'dictionary members were read synchronously');
            equal(firstAccesses.join(), accesses.join());
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[tokio::test]
async fn lazily_loaded_web_crypto_ignores_intrinsics_mutated_before_first_use() {
    for (name, mut runtime) in crypto_runtimes() {
        execute(
            &mut runtime,
            r#"
            // Web IDL sequence conversion must use the user-visible array iterator, so
            // it is not replaced here.
            Promise.prototype.then = function () {
                throw new Error('then used');
            };
            Object.freeze = () => {
                throw new Error('freeze used');
            };
            Array.prototype.includes = () => {
                throw new Error('includes used');
            };
            Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 1024 });
            DOMException.prototype.constructor = null;

            equal(crypto.getRandomValues(new Uint8Array(4)).length, 4);

            const key = await crypto.subtle.generateKey(
                { name: 'HMAC', hash: 'SHA-256' },
                true,
                ['sign'],
            );
            const signature = await crypto.subtle.sign('HMAC', key, ascii('data'));

            equal(signature.byteLength, 32);
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}
