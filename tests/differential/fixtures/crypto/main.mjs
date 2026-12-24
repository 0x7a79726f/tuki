import crypto from 'node:crypto';
import {
    invalidAiaExtensions,
    invalidCaExtensions,
    invalidLeafExtensions,
    invalidServerExtensions,
    validCaPem,
    validLeafPem,
} from './x509-invalid-extensions.mjs';

// OpenSSL-specific error text is excluded. DOMException messages are implementation
// defined, so only their names and codes are compared. Object keys are sorted because
// Node builds Web Crypto dictionaries in a different member order than Web IDL.
function canonical(value) {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }

    if (value === null || typeof value !== 'object') {
        return value;
    }

    const sorted = {};

    for (const key of Object.keys(value).sort()) {
        sorted[key] = canonical(value[key]);
    }

    return sorted;
}

function describe(value) {
    if (Buffer.isBuffer(value)) {
        return `Buffer:${value.toString('hex')}`;
    }

    if (value instanceof ArrayBuffer) {
        return `ArrayBuffer:${Buffer.from(value).toString('hex')}`;
    }

    return JSON.stringify(canonical(value));
}

function describeError(error) {
    if (error instanceof DOMException) {
        return `${error.name}:${error.code}`;
    }

    return `${error.name}:${error.code}:${error.message}`;
}

function record(name, operation) {
    let result;

    try {
        result = describe(operation());
    } catch (error) {
        result = `throws ${describeError(error)}`;
    }

    console.log(`${name} => ${result}`);
}

async function recordAsync(name, operation) {
    let result;

    try {
        result = describe(await operation());
    } catch (error) {
        result = `rejects ${describeError(error)}`;
    }

    console.log(`${name} => ${result}`);
}

function callback(operation) {
    return new Promise((resolve, reject) => {
        operation((error, value) => {
            if (error) {
                reject(error);
            } else {
                resolve(value);
            }
        });
    });
}

const algorithms = ['md5', 'sha1', 'sha256', 'sha384', 'sha512'];
const aliases = [
    'RSA-SHA256',
    'SHA256',
    'sha-512',
    'sha2-384',
    'ssl3-md5',
    'sha1WithRSAEncryption',
];
const inputs = [
    ['empty', ''],
    ['ascii', 'abc'],
    ['unicode', 'héllo \u{1f600}'],
    ['lone surrogate', '\ud800x'],
];

for (const algorithm of algorithms) {
    for (const [label, input] of inputs) {
        record(`hash ${algorithm} ${label}`, () => {
            return crypto.createHash(algorithm).update(input).digest('hex');
        });
    }

    record(`hmac ${algorithm}`, () => {
        return crypto.createHmac(algorithm, 'secret').update('message').digest('base64');
    });
}

for (const alias of aliases) {
    record(`alias ${alias}`, () => crypto.createHash(alias).update('x').digest('hex'));
}

for (const encoding of ['hex', 'base64', 'base64url', 'latin1', 'buffer', 'bogus', undefined]) {
    record(`digest encoding ${encoding}`, () => crypto.createHash('md5').digest(encoding));
}

for (const encoding of ['hex', 'base64', 'latin1', 'utf16le', 'ascii', 'bogus']) {
    record(`update encoding ${encoding}`, () => {
        return crypto.createHash('sha1').update('6162ff', encoding).digest('hex');
    });
}

record('hash copy', () => {
    const hash = crypto.createHash('sha256').update('prefix');
    const copy = hash.copy().update('-copy');

    return [hash.digest('hex'), copy.digest('hex')];
});

record('hash digest twice', () => {
    const hash = crypto.createHash('sha1');

    hash.digest();

    return hash.digest();
});

record('hash update after digest', () => {
    const hash = crypto.createHash('sha1');

    hash.digest();

    return hash.update('x');
});

record('hmac digest twice', () => {
    const hmac = crypto.createHmac('sha1', 'key');

    hmac.digest();

    return [hmac.digest('hex'), hmac.digest()];
});

record('hash unknown', () => crypto.createHash('whirlpool-x'));
record('hash number', () => crypto.createHash(1));
record('hash output length', () => crypto.createHash('sha1', { outputLength: 20 }).digest('hex'));
record('hash output length type', () => crypto.createHash('sha1', { outputLength: -1 }));
record('hash odd hex', () => crypto.createHash('sha1').update('abc', 'hex'));
record('hash update number', () => crypto.createHash('sha1').update(1));
record('hash typed arrays', () => {
    return crypto
        .createHash('sha1')
        .update(new Uint16Array([1, 2]))
        .update(new DataView(new ArrayBuffer(3)))
        .digest('hex');
});
record('hmac unknown', () => crypto.createHmac('nope', 'key'));
record('hmac key type', () => crypto.createHmac('sha1', 1));
record('hmac key encoding', () => {
    return crypto.createHmac('sha1', '6b6579', { encoding: 'hex' }).digest('hex');
});
record('hmac key array buffer', () => {
    return crypto.createHmac('sha1', new ArrayBuffer(70)).update('x').digest('hex');
});

record('timingSafeEqual equal', () => {
    return crypto.timingSafeEqual(Buffer.from('ab'), new Uint8Array([97, 98]));
});
record('timingSafeEqual different', () => {
    return crypto.timingSafeEqual(Buffer.from('ab'), Buffer.from('ac'));
});
record('timingSafeEqual length', () => crypto.timingSafeEqual(Buffer.alloc(1), Buffer.alloc(2)));
record('timingSafeEqual type', () => crypto.timingSafeEqual('a', Buffer.alloc(1)));

record('randomBytes length', () => crypto.randomBytes(7).length);
record('randomBytes negative', () => crypto.randomBytes(-1));
record('randomBytes large', () => crypto.randomBytes(2 ** 31));
record('randomBytes string', () => crypto.randomBytes('1'));
record('randomBytes callback', () => crypto.randomBytes(1, 1));
record('randomFillSync offset', () => crypto.randomFillSync(new Uint32Array(2), 3));
record('randomFillSync size', () => crypto.randomFillSync(new Uint32Array(2), 1, 2));
record('randomFillSync type', () => crypto.randomFillSync([]));
record('randomFill callback', () => crypto.randomFill(new Uint8Array(1), 0, 1));
record('randomFill zero', () => {
    let result;

    crypto.randomFill(new Uint8Array(0), (error, value) => {
        result = [error, value.length];
    });

    return result;
});
record('randomInt equal', () => crypto.randomInt(3, 3));
record('randomInt unsafe', () => crypto.randomInt(0, 2 ** 53));
record('randomInt range', () => crypto.randomInt(-1, 2 ** 48));
record('randomInt float', () => crypto.randomInt(1.5));
record('randomInt callback', () => crypto.randomInt(1, 2, 'x'));
record('randomInt single', () => crypto.randomInt(1));
record('randomUUID options', () => crypto.randomUUID(null));
record('randomUUID cache', () => crypto.randomUUID({ disableEntropyCache: 'yes' }));

record('pbkdf2 sha1', () => crypto.pbkdf2Sync('password', 'salt', 2, 20, 'sha1'));
record('pbkdf2 sha512', () => crypto.pbkdf2Sync('password', 'salt', 3, 70, 'sha512'));
record('pbkdf2 views', () => {
    return crypto.pbkdf2Sync(new Uint16Array([1]), new ArrayBuffer(2), 1, 8, 'md5');
});
record('pbkdf2 zero length', () => crypto.pbkdf2Sync('p', 's', 1, 0, 'sha1'));
record('pbkdf2 zero iterations', () => crypto.pbkdf2Sync('p', 's', 0, 1, 'sha1'));
record('pbkdf2 digest', () => crypto.pbkdf2Sync('p', 's', 1, 1, 'nope'));
record('pbkdf2 no digest', () => crypto.pbkdf2Sync('p', 's', 1, 1));
record('pbkdf2 order', () => crypto.pbkdf2Sync(1, null, 'x', 'y', 5));
record('pbkdf2 keylen', () => crypto.pbkdf2Sync('p', 's', 1, -1, 'sha1'));
record('pbkdf2 no callback', () => crypto.pbkdf2('p', 's', 1, 1, 'sha1'));

record('scrypt vector', () => crypto.scryptSync('', '', 64, { N: 16, r: 1, p: 1 }));
record('scrypt aliases', () => {
    return crypto.scryptSync('pw', 'salt', 16, { cost: 32, blockSize: 2, parallelization: 2 });
});
record('scrypt zero length', () => crypto.scryptSync('p', 's', 0));
record('scrypt zero options', () => crypto.scryptSync('p', 's', 8, { N: 0, r: 0, p: 0 }));
record('scrypt N', () => crypto.scryptSync('p', 's', 8, { N: 3 }));
record('scrypt pair', () => crypto.scryptSync('p', 's', 8, { r: 1, blockSize: 1 }));
record('scrypt maxmem type', () => crypto.scryptSync('p', 's', 8, { maxmem: -1 }));
record('scrypt N type', () => crypto.scryptSync('p', 's', 8, { N: 1.5 }));
record('scrypt keylen', () => crypto.scryptSync('p', 's', -1));
record('scrypt password', () => crypto.scryptSync(1, 's', 8));
record('scrypt no callback', () => crypto.scrypt('p', 's', 8, {}));

record('getHashes subset', () => {
    const hashes = crypto.getHashes();

    return ['md5', 'sha1', 'sha256', 'sha384', 'sha512', 'RSA-SHA256'].every((name) => {
        return hashes.includes(name);
    });
});

await recordAsync('pbkdf2 async', () => {
    return callback((done) => crypto.pbkdf2('password', 'salt', 2, 20, 'sha256', done));
});
await recordAsync('pbkdf2 async zero', () => {
    return callback((done) => crypto.pbkdf2('p', 's', 1, 0, 'sha1', done));
});
await recordAsync('scrypt async', () => {
    return callback((done) => crypto.scrypt('pw', 'salt', 32, { N: 1024 }, done));
});
await recordAsync('scrypt async default', () => {
    return callback((done) => crypto.scrypt('pw', 'salt', 8, done));
});
await recordAsync('randomBytes async', async () => {
    const bytes = await callback((done) => crypto.randomBytes(40000, done));

    return [Buffer.isBuffer(bytes), bytes.length];
});
await recordAsync('randomFill async', async () => {
    const view = await callback((done) => crypto.randomFill(new Uint16Array(4), 1, 2, done));

    return [view.constructor.name, view[0], view[3]];
});

const subtle = crypto.webcrypto.subtle;
const data = new TextEncoder().encode('data');

for (const name of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) {
    await recordAsync(`subtle digest ${name}`, () => subtle.digest(name, data));
}

await recordAsync('subtle digest lowercase', () => subtle.digest({ name: 'sha-256' }, data));
await recordAsync('subtle digest unknown', () => subtle.digest('SHA-3', data));

const keyBytes = new TextEncoder().encode('0123456789abcdef');

for (const hash of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) {
    await recordAsync(`subtle hmac ${hash}`, async () => {
        const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash }, true, [
            'sign',
            'verify',
        ]);
        const signature = await subtle.sign('HMAC', key, data);
        const verified = await subtle.verify('HMAC', key, signature, data);
        const jwk = await subtle.exportKey('jwk', key);

        return [
            Buffer.from(signature).toString('hex'),
            verified,
            jwk,
            key.algorithm,
            key.usages,
            key.type,
        ];
    });
}

await recordAsync('subtle generate defaults', async () => {
    const key = await subtle.generateKey({ name: 'HMAC', hash: 'SHA-384' }, true, ['sign']);
    const raw = await subtle.exportKey('raw', key);

    return [key.algorithm.length, raw.byteLength];
});
await recordAsync('subtle generate length', async () => {
    const key = await subtle.generateKey({ name: 'HMAC', hash: 'SHA-1', length: 13 }, true, [
        'verify',
    ]);
    const raw = await subtle.exportKey('raw', key);

    return [key.algorithm.length, raw.byteLength, key.usages];
});
await recordAsync('subtle import length', async () => {
    const key = await subtle.importKey(
        'raw',
        keyBytes,
        { name: 'HMAC', hash: 'SHA-1', length: 125 },
        false,
        ['sign'],
    );

    return [key.algorithm.length, key.extractable];
});
await recordAsync('subtle non-extractable', async () => {
    const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, [
        'sign',
    ]);

    return subtle.exportKey('raw', key);
});
await recordAsync('subtle wrong usage', async () => {
    const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, [
        'verify',
    ]);

    return subtle.sign('HMAC', key, data);
});
await recordAsync('subtle jwk round trip', async () => {
    const jwk = {
        kty: 'oct',
        k: 'MDEyMzQ1Njc4OWFiY2RlZg',
        alg: 'HS256',
        ext: true,
    };
    const key = await subtle.importKey('jwk', jwk, { name: 'HMAC', hash: 'SHA-256' }, true, [
        'sign',
    ]);

    return subtle.exportKey('jwk', key);
});
await recordAsync('subtle jwk wrong alg', () => {
    const jwk = { kty: 'oct', k: 'MDEy', alg: 'HS512' };

    return subtle.importKey('jwk', jwk, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
});
await recordAsync('subtle empty usages', () => {
    return subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, true, []);
});

record('getRandomValues quota', () => crypto.webcrypto.getRandomValues(new Uint8Array(65537)));
record('getRandomValues float', () => crypto.webcrypto.getRandomValues(new Float64Array(1)));
record('getRandomValues length', () => crypto.getRandomValues(new Int16Array(3)).length);

for (const name of ['PBKDF2', 'HKDF']) {
    const key = await subtle.importKey('raw', keyBytes, name.toLowerCase(), false, [
        'deriveBits',
        'deriveKey',
    ]);
    for (const hash of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) {
        const params = { name, hash, salt: data.subarray(1), info: data, iterations: 100 };
        await recordAsync(name + ' ' + hash + ' bits', () => subtle.deriveBits(params, key, 256));
        await recordAsync(name + ' ' + hash + ' key', async () => {
            const derived = await subtle.deriveKey(
                params,
                key,
                { name: 'HMAC', hash, length: 256 },
                true,
                ['sign'],
            );
            return [
                derived.algorithm,
                Buffer.from(await subtle.exportKey('raw', derived)).toString('hex'),
            ];
        });
    }
    const params = { name, hash: 'SHA-256', salt: data, info: data, iterations: 1 };
    await recordAsync(name + ' export denied', () => subtle.exportKey('raw', key));
    await recordAsync(name + ' invalid length', () => subtle.deriveBits(params, key, 7));
    // Compare DOMException cases without implementation-dependent TypeError messages.
    for (const length of [NaN, Infinity, -8, 2 ** 32 + 8]) {
        await recordAsync(name + ' range ' + length, async () => {
            try {
                await subtle.deriveBits(params, key, length);
                return 'accepted';
            } catch (error) {
                return error.name;
            }
        });
    }
    await recordAsync(name + ' zero length', () => subtle.deriveBits(params, key, 0));
}

for (const algorithm of algorithms) {
    record(`one-shot hash ${algorithm}`, () => crypto.hash(algorithm, 'abc'));
    record(`one-shot hash ${algorithm} buffer`, () => crypto.hash(algorithm, 'abc', 'buffer'));
}
record('one-shot hash base64', () => crypto.hash('sha256', 'abc', 'base64'));
record('one-shot hash options', () => crypto.hash('SHA-256', 'abc', { outputEncoding: 'hex' }));
record('one-shot hash output length', () => crypto.hash('sha256', 'abc', { outputLength: 32 }));
record('one-shot hash output length invalid', () => {
    return crypto.hash('sha256', 'abc', { outputLength: 16 });
});
record('one-shot hash unknown', () => crypto.hash('nope', 'abc'));
record('one-shot hash bad encoding', () => crypto.hash('sha256', 'abc', 'bogus'));
record('one-shot hash bad input', () => crypto.hash('sha256', 1));
record('one-shot hash bad option type', () => {
    return crypto.hash('sha256', 'abc', { functionName: 1 });
});
record('one-shot hash bad option NUL', () => {
    return crypto.hash('sha256', 'abc', { functionName: 'a\0b' });
});
record('one-shot hash output length before options', () => {
    return crypto.hash('sha256', 'abc', { outputLength: 16, customization: 'x' });
});
record('one-shot hash detached customization', () => {
    const value = new Uint8Array([0]);
    const buffer = value.buffer;

    structuredClone(buffer, { transfer: [buffer] });
    try {
        return crypto.hash('sha256', 'abc', { customization: value });
    } catch {
        return 'throws';
    }
});

const hkdfIkm = Buffer.alloc(22, 0x0b);
const hkdfSalt = Buffer.from('000102030405060708090a0b0c', 'hex');
const hkdfInfo = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex');

for (const digest of algorithms) {
    record(`hkdfSync ${digest}`, () => {
        return crypto.hkdfSync(digest, hkdfIkm, hkdfSalt, hkdfInfo, 42);
    });
}
record('hkdfSync empty salt', () => crypto.hkdfSync('sha256', hkdfIkm, '', '', 42));
record('hkdfSync alias', () => crypto.hkdfSync('sha-256', hkdfIkm, hkdfSalt, hkdfInfo, 42));
record('hkdfSync zero length', () => crypto.hkdfSync('sha256', 'k', 's', 'i', 0));
record('hkdfSync too long', () => crypto.hkdfSync('sha256', 'k', 's', 'i', 255 * 32 + 1));
record('hkdfSync bad digest', () => crypto.hkdfSync('nope', 'k', 's', 'i', 16));
record('hkdfSync bad info', () => crypto.hkdfSync('sha256', 'k', 's', 'i'.repeat(1025), 16));
record('hkdfSync bad ikm', () => crypto.hkdfSync('sha256', 1, 's', 'i', 16));
record('hkdfSync length string', () => crypto.hkdfSync('sha256', 'k', 's', 'i', '16'));
record('hkdfSync length negative', () => crypto.hkdfSync('sha256', 'k', 's', 'i', -1));
record('hkdfSync length NaN', () => crypto.hkdfSync('sha256', 'k', 's', 'i', NaN));
record('hkdf missing callback', () => crypto.hkdf('sha256', 'k', 's', 'i', 16));
record('hkdf bad ikm missing callback', () => crypto.hkdf('sha256', 1, 's', 'i', 16));
record('hkdf bad digest missing callback', () => crypto.hkdf('nope', 'k', 's', 'i', 16));
record('hkdf bad keylen missing callback', () => {
    return crypto.hkdf('sha256', 'k', 's', 'i', 255 * 32 + 1);
});
record('hkdf zero length missing callback', () => crypto.hkdf('sha256', 'k', 's', 'i', 0));
record('hkdf bad callback bad digest', () => crypto.hkdf('nope', 'k', 's', 'i', 16, 1));

const hmacCryptoKey = await crypto.webcrypto.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    true,
    ['sign'],
);
record('hkdfSync CryptoKey', () => crypto.hkdfSync('sha256', hmacCryptoKey, 's', 'i', 16));

await recordAsync('hkdf async', () => {
    return callback((done) => crypto.hkdf('sha256', hkdfIkm, hkdfSalt, hkdfInfo, 42, done));
});
await recordAsync('hkdf async md5', () => {
    return callback((done) => crypto.hkdf('md5', 'key', 'salt', 'info', 16, done));
});
await recordAsync('hkdf async zero length', () => {
    return callback((done) => crypto.hkdf('sha256', 'k', 's', 'i', 0, done));
});

record('randomUUIDv7 shape', () => {
    const value = crypto.randomUUIDv7();
    const timestamp = parseInt(value.slice(0, 8) + value.slice(9, 13), 16);

    return {
        format: /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value),
        timestamp: Math.abs(timestamp - Date.now()) < 5000,
    };
});
record('randomUUIDv7 bad option', () => crypto.randomUUIDv7({ disableEntropyCache: 1 }));

await recordAsync('subtle HKDF MD5 rejected', async () => {
    const key = await crypto.webcrypto.subtle.importKey('raw', Buffer.from('key'), 'HKDF', false, [
        'deriveBits',
    ]);

    return crypto.webcrypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'MD5', salt: Buffer.from('salt'), info: Buffer.from('info') },
        key,
        128,
    );
});

const cipherKey = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
const cipherIv = Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex');

for (const mode of [
    'aes-128-cbc',
    'aes-192-ctr',
    'aes-128-ecb',
    'aes-256-gcm',
    'chacha20-poly1305',
]) {
    record(`cipher ${mode}`, () => {
        const length = mode.includes('192')
            ? 24
            : mode.includes('256') || mode.includes('chacha')
              ? 32
              : 16;
        const key = Buffer.alloc(length, 7);
        const iv = mode.endsWith('ecb')
            ? null
            : mode.endsWith('gcm') || mode.includes('chacha')
              ? Buffer.alloc(12, 5)
              : Buffer.alloc(16, 5);
        const cipher = crypto.createCipheriv(mode, key, iv);

        if (mode.endsWith('gcm') || mode === 'chacha20-poly1305') {
            cipher.setAAD(Buffer.from('aad'));
        }

        const ciphertext = Buffer.concat([cipher.update('hello world'), cipher.final()]);
        const tag =
            mode.endsWith('gcm') || mode === 'chacha20-poly1305' ? cipher.getAuthTag() : undefined;

        return ciphertext.toString('hex') + (tag === undefined ? '' : ':' + tag.toString('hex'));
    });
}
record('cipher unknown', () => crypto.createCipheriv('nope', cipherKey, cipherIv));
record('cipher bad key length', () =>
    crypto.createCipheriv('aes-128-cbc', Buffer.alloc(15), cipherIv),
);
record('cipher bad iv length', () =>
    crypto.createCipheriv('aes-128-cbc', cipherKey, Buffer.alloc(15)),
);
record('cipher information', () => crypto.getCipherInfo('aes-128-cbc'));
record('cipher information alias', () => crypto.getCipherInfo('aes128'));
record('cipher information gcm', () => crypto.getCipherInfo('aes-128-gcm'));
record('cipher information missing', () => crypto.getCipherInfo('nope'));
record('cipher list contains supported', () => {
    const ciphers = crypto.getCiphers();

    return ['aes-128-cbc', 'aes-256-gcm', 'chacha20-poly1305'].every((name) =>
        ciphers.includes(name),
    );
});
record('cipher gcm tag length', () => {
    return crypto.createCipheriv('aes-128-gcm', cipherKey, Buffer.alloc(12), { authTagLength: 5 });
});
record('cipher gcm tag option type', () => {
    return crypto.createCipheriv('aes-128-gcm', cipherKey, Buffer.alloc(12), {
        authTagLength: '8',
    });
});

record('ecdh fixed public key', () => {
    const ecdh = crypto.createECDH('prime256v1');
    const privateKey = Buffer.alloc(32);

    privateKey[31] = 1;
    ecdh.setPrivateKey(privateKey);

    return [ecdh.getPublicKey('hex'), ecdh.getPublicKey('hex', 'compressed')];
});
record('ecdh short private scalar', () => {
    const ecdh = crypto.createECDH('prime256v1');

    ecdh.setPrivateKey(Buffer.from([1]));

    return ecdh.getPublicKey('hex');
});
record('ecdh invalid curve', () => crypto.createECDH('x25519'));
record('ecdh invalid format', () => crypto.createECDH('prime256v1').getPublicKey(null, 'nope'));

record('argon2 vector', () => {
    return crypto.argon2Sync('argon2id', {
        message: 'password',
        nonce: Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'),
        parallelism: 1,
        tagLength: 32,
        memory: 16,
        passes: 2,
        secret: 'secret',
        associatedData: 'data',
    });
});
record('argon2 bad algorithm', () => crypto.argon2Sync('nope', {}));

record('fips and secure heap', () => {
    return [crypto.getFips(), crypto.secureHeapUsed()];
});
record('random aliases', () => {
    return [
        crypto.pseudoRandomBytes === crypto.randomBytes,
        crypto.prng === crypto.randomBytes,
        crypto.rng === crypto.randomBytes,
    ];
});

for (const action of ['malformed', 'duplicate']) {
    for (const key of ['bc', 'ku', 'ski', 'aki']) {
        record(`x509 invalid ca extension ${key} ${action}`, () => {
            const cert = new crypto.X509Certificate(invalidCaExtensions[action][key]);
            const leaf = new crypto.X509Certificate(validLeafPem);

            return [cert.ca, cert.keyUsage, leaf.checkIssued(cert), cert.checkIssued(cert)];
        });
        record(`x509 invalid leaf extension ${key} ${action}`, () => {
            const cert = new crypto.X509Certificate(invalidLeafExtensions[action][key]);
            const ca = new crypto.X509Certificate(validCaPem);

            return [cert.ca, cert.keyUsage, cert.checkIssued(ca), ca.checkIssued(cert)];
        });
    }

    for (const key of ['eku', 'san']) {
        record(`x509 invalid server extension ${key} ${action}`, () => {
            const cert = new crypto.X509Certificate(invalidServerExtensions[action][key]);

            return [cert.ca, cert.keyUsage, cert.subjectAltName, cert.checkIssued(cert)];
        });
    }

    for (const key of ['san', 'aia']) {
        record(`x509 invalid aia extension ${key} ${action}`, () => {
            const cert = new crypto.X509Certificate(invalidAiaExtensions[action][key]);

            return [cert.ca, cert.infoAccess, cert.subjectAltName, cert.checkIssued(cert)];
        });
    }
}
