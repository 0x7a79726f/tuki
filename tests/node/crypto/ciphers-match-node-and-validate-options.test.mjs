// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import {
    Cipheriv,
    Decipheriv,
    createCipheriv,
    createDecipheriv,
    getCipherInfo,
    getCiphers,
} from 'node:crypto';

const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
const iv = Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex');
const message = Buffer.from('The quick brown fox jumps over the lazy dog');

const blockVectors = {
    'aes-128-cbc':
        'c266e35281a049a1f4c9cbe46e26e51880f4c059854fcac83a524027ffbc7408a3c5483ae92153bcaf5cb8083d3b9597',
    'aes-192-cbc':
        'caca076413ca9276f21bb8b76e8482db2c75c39cc8e243bf096d5c5a7f4aa3485041f147a0a3461de3fef9c6e7d55a0d',
    'aes-256-cbc':
        '44a2095d230bfe4e941e6e20d7c2e3b2499548fa4865ed97a1f6a547edbbaa4b78a2a11931cf92a95f9381cf6b0fa951',
    'aes-128-ctr':
        '9f82b3663fd6d3bfc7c76510eed1ab2b85b7c87a06f202e62815454a2571a3f2892e3e00a210531d4757eb',
    'aes-192-ctr':
        '716e7f9fbefd92fbe15be48f00f99edb27dc1e1a8669546fb3e5ac9fcddae5d544a9a40c53342399809889',
    'aes-256-ctr':
        'e77446b4523e1922dc0a45529809ad4bd15dbfa9f68f860ea501342e3659f01cb3a5dc13a8d91cade9f6d4',
    'aes-128-ecb':
        '7a87a0eed5b4a7ea615cdd6f56c27e3afa7e1f34c5a76d7b19c1276859701f67f11dc07dbeedc37de31d324d50f23439',
    'aes-192-ecb':
        'e332b26526c774658d0e49fd1a3fa755e2cf263d1c3238b1ddca3315debe0b42953ae4f15b5d20594c8238381dec20f7',
    'aes-256-ecb':
        '24f98119ec51883f070e36294a87cf5dc827c1d1cf9de4b33f6d63ec84654609712e8889e9d5fc43f239f99a601e7579',
    'aes-128-cfb':
        '9f82b3663fd6d3bfc7c76510eed1ab2beab5ccdde34355e01b81926591ce74dba88a71c24643ec2ec8feaf',
    'aes-192-cfb':
        '716e7f9fbefd92fbe15be48f00f99edbfa2aaa4f729d7ffea2374a996c66590ba8bbdba373933ff31aefae',
    'aes-256-cfb':
        'e77446b4523e1922dc0a45529809ad4b9e071353c7ef308a6231f92d621e63f50134535c4ed660f9d21895',
    'aes-128-ofb':
        '9f82b3663fd6d3bfc7c76510eed1ab2b2207c672f2a222eb5e2833a6c1dfb3f8260404ee7d69d03dc1a0cf',
    'aes-192-ofb':
        '716e7f9fbefd92fbe15be48f00f99edb4b8052b283443a02d91684e7850652d808a9a970c598587b0874ed',
    'aes-256-ofb':
        'e77446b4523e1922dc0a45529809ad4b2691aaa36437627f74ff58e751769ab405972d273a4d15ead5b2d9',
};

const aeadVectors = [
    [
        'aes-128-gcm',
        16,
        '2be2ea74b893bdb13d681388b3f35722babea008ab30090a94fad4be93dd6ae923fa1b985da5dcab594c17',
        'd624f27e4bc5e9252f5e4cf6abe03906',
    ],
    [
        'aes-192-gcm',
        24,
        '062389cb6b0446dd3fb5aef0a7ea6bfa494602f8d2c01d2660b5139833920a5d840a7187df327197bdac60',
        '295862da8c2951f39da45334a9aac0c9',
    ],
    [
        'aes-256-gcm',
        32,
        '424aba44c3a97e22c12ea871bc902972512800111b439b6b543d367b6e59f54c5ed4a9267df5a1252f542e',
        '6be2667cfb867ccf57932fde03344757',
    ],
    [
        'chacha20-poly1305',
        32,
        'a8879823bbff8a8532ecea4975c84260da7023ee28966dae9d02c1dab5c1b1037b9814b45c2c8f681f9332',
        'c51133f561e5df9cac370a6fd7bb0389',
    ],
];

test('AES block and stream modes match Node vectors', () => {
    for (const [mode, expected] of Object.entries(blockVectors)) {
        const length = mode.includes('128') ? 16 : mode.includes('192') ? 24 : 32;
        const cipherKey = Buffer.alloc(length, 7);
        const cipherIv = mode.endsWith('ecb') ? null : iv;
        const cipher = createCipheriv(mode, cipherKey, cipherIv);

        assert(cipher instanceof Cipheriv, mode);

        const encrypted = Buffer.concat([
            cipher.update(message.subarray(0, 10)),
            cipher.update(message.subarray(10)),
            cipher.final(),
        ]);

        equal(encrypted.toString('hex'), expected, mode);

        const decipher = createDecipheriv(mode, cipherKey, cipherIv);

        assert(decipher instanceof Decipheriv, mode);

        const decrypted = Buffer.concat([
            decipher.update(encrypted.subarray(0, 7)),
            decipher.update(encrypted.subarray(7)),
            decipher.final(),
        ]);

        equal(decrypted.toString('utf8'), message.toString('utf8'), mode);
    }
});

test('authenticated ciphers match Node vectors and tag lengths', () => {
    for (const [mode, length, expectedCiphertext, expectedTag] of aeadVectors) {
        const cipherKey = Buffer.alloc(length, 3);
        const nonce = Buffer.alloc(12, 5);

        for (const tagLength of [undefined, 8, 4]) {
            const options = tagLength === undefined ? undefined : { authTagLength: tagLength };
            const cipher = createCipheriv(mode, cipherKey, nonce, options);

            cipher.setAAD(Buffer.from('aad'));

            const ciphertext = Buffer.concat([
                cipher.update(message.subarray(0, 7)),
                cipher.update(message.subarray(7)),
                cipher.final(),
            ]);
            const tag = cipher.getAuthTag();
            const expectedLength = tagLength ?? 16;

            equal(ciphertext.toString('hex'), expectedCiphertext, mode);
            equal(tag.toString('hex'), expectedTag.slice(0, expectedLength * 2), mode);

            const decipher = createDecipheriv(mode, cipherKey, nonce, options);

            decipher.setAAD(Buffer.from('aad'));
            decipher.setAuthTag(tag);

            const decrypted = Buffer.concat([
                decipher.update(ciphertext.subarray(0, 7)),
                decipher.update(ciphertext.subarray(7)),
                decipher.final(),
            ]);

            equal(decrypted.toString('utf8'), message.toString('utf8'), mode);
        }
    }
});

test('GCM AAD updates append and authentication fails on tampering', () => {
    const cipherKey = Buffer.alloc(16, 3);
    const nonce = Buffer.alloc(12, 5);
    const cipher = createCipheriv('aes-128-gcm', cipherKey, nonce);

    cipher.setAAD(Buffer.from('a'));
    cipher.setAAD(Buffer.from('b'));

    const ciphertext = Buffer.concat([cipher.update(message), cipher.final()]);
    const tag = cipher.getAuthTag();
    const combined = createCipheriv('aes-128-gcm', cipherKey, nonce);

    combined.setAAD(Buffer.from('ab'));
    equal(
        Buffer.concat([combined.update(message), combined.final()]).equals(ciphertext),
        true,
        'AAD is concatenated',
    );
    equal(combined.getAuthTag().equals(tag), true, 'tag covers concatenated AAD');

    const badTag = createDecipheriv('aes-128-gcm', cipherKey, nonce);

    badTag.setAAD(Buffer.from('ab'));
    badTag.setAuthTag(Buffer.alloc(16));
    assert(badTag.update(ciphertext).length > 0, 'decrypt update streams');
    throwsLike(() => badTag.final(), {
        name: 'Error',
        message: 'Unsupported state or unable to authenticate data',
    });

    const badAad = createDecipheriv('aes-128-gcm', cipherKey, nonce);

    badAad.setAAD(Buffer.from('other'));
    badAad.setAuthTag(tag);
    badAad.update(ciphertext);
    throwsLike(() => badAad.final(), {
        name: 'Error',
        message: 'Unsupported state or unable to authenticate data',
    });

    const inferred = createDecipheriv('aes-128-gcm', cipherKey, nonce);

    inferred.setAAD(Buffer.from('ab'));
    inferred.setAuthTag(tag.subarray(0, 8));
    equal(
        Buffer.concat([inferred.update(ciphertext), inferred.final()]).toString(),
        message.toString(),
    );
});

test('block cipher padding, update buffering and output encodings match Node', () => {
    const cipher = createCipheriv('aes-128-cbc', key, iv);

    equal(cipher.update(Buffer.from('hello')).length, 0);
    equal(cipher.final().length, 16);

    const exact = createCipheriv('aes-128-cbc', key, iv);

    equal(exact.update(Buffer.alloc(32)).length, 32);
    equal(exact.final().length, 16);

    const noPadding = createCipheriv('aes-128-cbc', key, iv);

    noPadding.setAutoPadding(false);
    equal(noPadding.update(Buffer.alloc(5)).length, 0);
    equal(noPadding.update(Buffer.alloc(5)).length, 0);
    equal(noPadding.update(Buffer.alloc(6)).length, 16);

    const bad = createDecipheriv('aes-128-cbc', key, iv);

    bad.update(Buffer.alloc(16));
    throwsLike(() => bad.final(), { code: 'ERR_OSSL_BAD_DECRYPT' });

    const decoder = createCipheriv('aes-128-ctr', key, iv);
    const hex = decoder.update(Buffer.from([0, 1, 2, 3, 4]), undefined, 'hex');
    const end = decoder.final('hex');

    equal(typeof hex, 'string');
    equal(hex.length + end.length, 10);

    throwsLike(
        () => {
            const changing = createCipheriv('aes-128-cbc', key, iv);

            changing.update(Buffer.alloc(16), undefined, 'hex');
            changing.update(Buffer.alloc(16), undefined, 'utf8');
        },
        { name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE' },
    );
    throwsLike(
        () => createCipheriv('aes-128-cbc', key, iv).update(Buffer.alloc(16), undefined, 'bogus'),
        { name: 'TypeError', code: 'ERR_UNKNOWN_ENCODING' },
    );
});

test('cipher arguments and states report Node-compatible errors', () => {
    throwsLike(() => createCipheriv('nope', key, iv), {
        name: 'Error',
        code: 'ERR_CRYPTO_UNKNOWN_CIPHER',
    });
    throwsLike(() => createCipheriv(1, key, iv), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', Buffer.alloc(15), iv), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', key, Buffer.alloc(15)), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', key, null), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('aes-128-ecb', key, Buffer.alloc(16)), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    equal(createCipheriv('aes-128-ecb', key, null).final().length, 16);
    throwsLike(() => createCipheriv('aes-128-gcm', key, Buffer.alloc(12), { authTagLength: 5 }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_AUTH_TAG',
    });
    throwsLike(() => createCipheriv('aes-128-gcm', key, Buffer.alloc(12), { authTagLength: '8' }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => createCipheriv('aes-128-gcm', key, Buffer.alloc(0)), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });

    const cipher = createCipheriv('aes-128-gcm', key, Buffer.alloc(12));

    throwsLike(() => cipher.getAuthTag(), {
        name: 'Error',
        code: 'ERR_CRYPTO_INVALID_STATE',
    });
    cipher.update('x');
    throwsLike(() => cipher.setAAD('a'), {
        name: 'Error',
        code: 'ERR_CRYPTO_INVALID_STATE',
    });
    cipher.final();
    equal(cipher.getAuthTag().length, 16);

    const block = createCipheriv('aes-128-cbc', key, iv);

    block.final();
    throwsLike(() => block.final(), { name: 'Error', code: 'ERR_CRYPTO_INVALID_STATE' });
    throwsLike(() => block.update('x'), {
        name: 'Error',
        message: 'Trying to add data in unsupported state',
    });

    const unsupported = createCipheriv('aes-128-cbc', key, iv);

    throwsLike(() => unsupported.getAuthTag(), {
        name: 'Error',
        code: 'ERR_CRYPTO_INVALID_STATE',
    });
    throwsLike(() => createDecipheriv('aes-128-cbc', key, iv).setAuthTag(Buffer.alloc(16)), {
        name: 'Error',
        code: 'ERR_CRYPTO_INVALID_STATE',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', key, iv).update(5), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', key, iv).update('abc', 'hex'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
});

test('getCiphers and getCipherInfo agree with implemented ciphers', () => {
    const names = getCiphers();

    assert(names.includes('aes-128-cbc') && names.includes('chacha20-poly1305'), 'names');
    names.push('mutated');
    assert(!getCiphers().includes('mutated'), 'copy');

    for (const name of getCiphers()) {
        const info = getCipherInfo(name);

        assert(info !== undefined, name);

        const cipherKey = Buffer.alloc(info.keyLength, 1);
        const cipherIv = name.endsWith('ecb') ? null : Buffer.alloc(info.ivLength ?? 12, 2);
        const cipher = createCipheriv(name, cipherKey, cipherIv);

        cipher.update('x');
        cipher.final();
    }

    equal(getCipherInfo('aes128').name, 'aes-128-cbc');
    assert(getCiphers().includes('aes128'), 'alias listed');
    equal(getCipherInfo(419).name, 'aes-128-cbc');
    equal(getCipherInfo('aes-128-cbc', { keyLength: 16 }).nid, 419);
    equal(getCipherInfo('aes-128-cbc', { keyLength: 32 }), undefined);
    equal(getCipherInfo('aes-128-cbc', { ivLength: 12 }), undefined);
    equal(getCipherInfo(0), undefined);

    const info = getCipherInfo('aes-128-gcm');

    equal(info.mode, 'gcm');
    equal(info.blockSize, 1);
    equal(info.ivLength, 12);
    equal(info.keyLength, 16);
    throwsLike(() => getCipherInfo(null), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => getCipherInfo('aes-128-cbc', { keyLength: 1.5 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
});

test('cipher creation validates IV, tag length, then key length like Node', () => {
    const shortKey = Buffer.alloc(15);
    const goodKey = Buffer.alloc(16);
    const goodIv = Buffer.alloc(16);
    const shortIv = Buffer.alloc(15);
    const gcmIv = Buffer.alloc(12);
    const chachaKey = Buffer.alloc(32);

    throwsLike(() => createCipheriv('nope', shortKey, shortIv), {
        name: 'Error',
        code: 'ERR_CRYPTO_UNKNOWN_CIPHER',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', shortKey, shortIv), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('aes-128-cbc', shortKey, goodIv), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
    });
    throwsLike(() => createCipheriv('aes-128-gcm', shortKey, null, { authTagLength: 5 }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('aes-128-gcm', shortKey, gcmIv, { authTagLength: 5 }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_AUTH_TAG',
    });
    throwsLike(() => createCipheriv('aes-128-gcm', shortKey, gcmIv, { authTagLength: 8 }), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
    });
    throwsLike(() => createDecipheriv('aes-128-gcm', shortKey, gcmIv, { authTagLength: 5 }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_AUTH_TAG',
    });
    throwsLike(() => createCipheriv('chacha20-poly1305', shortKey, shortIv), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('chacha20-poly1305', shortKey, gcmIv, { authTagLength: 0 }), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_AUTH_TAG',
    });
    throwsLike(() => createCipheriv('chacha20-poly1305', shortKey, gcmIv, { authTagLength: 16 }), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
    });
    throwsLike(() => createCipheriv('aes-128-ecb', shortKey, goodIv), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });
    throwsLike(() => createCipheriv('aes-128-ecb', shortKey, Buffer.alloc(0)), {
        name: 'RangeError',
        code: 'ERR_CRYPTO_INVALID_KEYLEN',
    });
    throwsLike(() => createCipheriv('aes-128-ecb', goodKey, 'a'), {
        name: 'TypeError',
        code: 'ERR_CRYPTO_INVALID_IV',
    });

    const ecbKey = Buffer.alloc(16, 7);

    for (const emptyIv of [Buffer.alloc(0), '']) {
        const encryptor = createCipheriv('aes-128-ecb', ecbKey, emptyIv);
        const encrypted = Buffer.concat([encryptor.update(message), encryptor.final()]);

        equal(encrypted.toString('hex'), blockVectors['aes-128-ecb']);

        const decryptor = createDecipheriv('aes-128-ecb', ecbKey, emptyIv);

        equal(
            Buffer.concat([decryptor.update(encrypted), decryptor.final()]).toString(),
            message.toString(),
        );
    }

    const chacha = createCipheriv('chacha20-poly1305', chachaKey, gcmIv);

    chacha.update('x');
    throwsLike(() => chacha.setAAD('aad'), { code: 'ERR_CRYPTO_INVALID_STATE' });
});

test('zero-length updates keep AAD open for GCM and ChaCha20-Poly1305', () => {
    const vectors = [
        ['aes-128-gcm', Buffer.alloc(16, 3)],
        ['chacha20-poly1305', Buffer.alloc(32, 3)],
    ];
    const nonce = Buffer.alloc(12, 5);
    const aad = Buffer.from('aad');

    for (const [name, cipherKey] of vectors) {
        const reference = createCipheriv(name, cipherKey, nonce);

        reference.setAAD(aad);
        const ciphertext = Buffer.concat([reference.update(message), reference.final()]);
        const tag = reference.getAuthTag();
        const expected = Buffer.concat([ciphertext, tag]);

        for (const empty of [Buffer.alloc(0), '']) {
            const encryptor = createCipheriv(name, cipherKey, nonce);

            encryptor.update(empty);
            encryptor.setAAD(aad);
            encryptor.setAAD(Buffer.alloc(0));
            const actual = Buffer.concat([
                encryptor.update(message),
                encryptor.final(),
                encryptor.getAuthTag(),
            ]);

            equal(actual.toString('hex'), expected.toString('hex'), name);

            const decryptor = createDecipheriv(name, cipherKey, nonce);

            decryptor.update(empty);
            decryptor.setAAD(aad);
            decryptor.setAAD(Buffer.alloc(0));
            decryptor.setAuthTag(tag);
            equal(
                Buffer.concat([decryptor.update(ciphertext), decryptor.final()]).toString(),
                message.toString(),
                name,
            );
        }
    }
});

test('getCipherInfo treats options as capability queries like Node', () => {
    const gcm = getCipherInfo('aes-128-gcm', { ivLength: 16 });

    assert(gcm !== undefined, 'GCM accepts any IV length');
    equal(gcm.ivLength, 16);
    equal(gcm.keyLength, 16);
    equal(Object.keys(gcm).join(','), 'mode,name,nid,blockSize,ivLength,keyLength');

    const gcmOmitted = getCipherInfo('aes-128-gcm', { ivLength: 0 });

    assert(gcmOmitted !== undefined, 'GCM ivLength 0 keeps info');
    equal(Object.hasOwn(gcmOmitted, 'ivLength'), false);
    equal(Object.keys(gcmOmitted).join(','), 'mode,name,nid,blockSize,keyLength');

    const gcmNegative = getCipherInfo('aes-128-gcm', { ivLength: -1 });

    equal(gcmNegative.ivLength, -1);
    equal(getCipherInfo('aes-128-gcm', { ivLength: 16, keyLength: 12 }), undefined);
    equal(getCipherInfo('aes-128-gcm', { ivLength: 16, keyLength: 16 }).ivLength, 16);

    const cbc = getCipherInfo('aes-128-cbc');

    equal(Object.keys(cbc).join(','), 'mode,name,nid,blockSize,ivLength,keyLength');
    equal(getCipherInfo('aes-128-cbc', { ivLength: 16 }).ivLength, 16);
    equal(getCipherInfo('aes-128-cbc', { ivLength: 0 }), undefined);
    equal(getCipherInfo('aes-128-ecb', { ivLength: 0 }).ivLength, undefined);
    equal(getCipherInfo('chacha20-poly1305', { ivLength: 0 }), undefined);
    equal(
        Object.keys(getCipherInfo('chacha20-poly1305')).join(','),
        'mode,name,nid,ivLength,keyLength',
    );
});
