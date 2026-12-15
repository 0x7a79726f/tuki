import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import crypto, {
    KeyObject,
    constants,
    createHmac,
    createSecretKey,
    generateKey,
    generateKeySync,
} from 'node:crypto';
import { promisify, types } from 'node:util';

test('secret keys report their type, size and contents', () => {
    const key = createSecretKey(Buffer.from('abc'));

    equal(key.type, 'secret');
    equal(key.symmetricKeySize, 3);
    equal(key.asymmetricKeyType, undefined);
    equal(Object.prototype.toString.call(key), '[object KeyObject]');
    assert(key instanceof KeyObject, 'instanceof KeyObject');
    assert(types.isKeyObject(key), 'util.types.isKeyObject');
    assert(!types.isKeyObject({}), 'plain objects are not key objects');

    equal(key.export().toString('hex'), '616263');
    equal(key.export({ format: 'buffer' }).toString(), 'abc');
    equal(JSON.stringify(key.export({ format: 'jwk' })), '{"kty":"oct","k":"YWJj"}');
    equal(createSecretKey('6162', 'hex').symmetricKeySize, 2);
    equal(createSecretKey(new Uint8Array(0)).symmetricKeySize, 0);
});

test('secret keys copy their input and compare by contents', () => {
    const source = Buffer.from('abc');
    const key = createSecretKey(source);

    source[0] = 0;
    key.export()[1] = 0;

    equal(key.export().toString(), 'abc');
    assert(key.equals(createSecretKey('abc')), 'equal contents');
    assert(!key.equals(createSecretKey('abd')), 'different contents');
    assert(!key.equals(createSecretKey('abcd')), 'different lengths');
});

test('HMAC accepts a secret KeyObject', () => {
    const fromKeyObject = createHmac('sha256', createSecretKey('key')).update('data');
    const fromString = createHmac('sha256', 'key').update('data');

    equal(fromKeyObject.digest('hex'), fromString.digest('hex'));
});

test('generated secret keys have the requested length', async () => {
    equal(generateKeySync('hmac', { length: 20 }).symmetricKeySize, 2);
    equal(generateKeySync('aes', { length: 256 }).symmetricKeySize, 32);

    const key = await promisify(generateKey)('aes', { length: 128 });

    equal(key.symmetricKeySize, 16);
});

test('key APIs validate their arguments like Node', () => {
    const key = createSecretKey('abc');

    throwsLike(() => key.export({ format: 'pem' }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message:
            "The property 'options.format' must be one of: undefined, 'buffer', 'jwk'. " +
            "Received 'pem'",
    });
    throwsLike(() => key.equals({}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The "otherKeyObject" argument must be an instance of KeyObject. ' +
            'Received an instance of Object',
    });
    throwsLike(() => new KeyObject(), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message: "The argument 'type' is invalid. Received undefined",
    });
    throwsLike(() => new KeyObject('secret', {}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => createSecretKey(5), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => generateKeySync('aes', { length: 100 }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => generateKeySync('hmac', { length: 7 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => generateKeySync('foo', {}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => generateKey('aes', { length: 128 }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('functions referenced at load time by packages such as jose exist', () => {
    for (const name of ['generateKeyPair', 'sign', 'verify', 'pbkdf2']) {
        equal(typeof promisify(crypto[name]), 'function');
    }

    equal(constants.RSA_PKCS1_PADDING, 1);
    equal(constants.RSA_PKCS1_PSS_PADDING, 6);
    equal(constants.POINT_CONVERSION_UNCOMPRESSED, 4);
});
