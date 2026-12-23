// Parsing, signing, encryption and key pair generation for RSA, EC and Ed25519 keys.
import {
    asymmetricDecrypt,
    asymmetricDiffieHellman,
    asymmetricEncrypt,
    asymmetricGenerate,
    asymmetricGenerateAsync,
    asymmetricKeyFromDer,
    asymmetricKeyFromJwk,
    asymmetricKeyFromPem,
    asymmetricKeyIsPrivate,
    asymmetricKeyPublic,
    asymmetricPrivateEncrypt,
    asymmetricPublicDecrypt,
    asymmetricSign,
    asymmetricVerify,
    digestLength,
} from 'tuki:crypto/ops';
import type { NativeAsymmetricKey } from 'tuki:crypto/ops';
import { bufferFrom, bufferToString, fromBytes } from 'tuki:node/buffer';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateFunction,
    validateInt32,
    validateObject,
    validateString,
    validateUint32,
} from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { isArrayBuffer, nativeBytes } from 'tuki:encoding/bytes';
import { primordials } from 'tuki:core/primordials';
import {
    KeyObject,
    asymmetricKeyMaterial,
    asymmetricKeyObject,
    validateKeyEncoding,
} from 'tuki:node-crypto/keys';

const {
    Error,
    TypeError,
    Uint8Array,
    ArrayBufferIsView,
    ArrayPrototypePush,
    ObjectDefineProperty,
    Promise: PromiseCtor,
    PromisePrototypeThen,
    ReflectApply,
    SymbolFor,
    TypedArraySet,
    TypedArrayLength,
} = primordials;

const PUBLIC_KEY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, ' +
    'or CryptoKey';
const PRIVATE_KEY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, or URL';
const DATA_INPUT = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';

const RSA_PKCS1_PADDING = 1;
const RSA_PKCS1_OAEP_PADDING = 4;
const RSA_PKCS1_PSS_PADDING = 6;
const RSA_PSS_SALTLEN_MAX_SIGN = -2;

// Key types Node supports that Tuki cannot generate or use yet.
const UNSUPPORTED_KEY_TYPES = ['rsa-pss', 'dsa', 'dh', 'ed448', 'x448'];

type Purpose = 'public' | 'private';

interface KeyOptions {
    native: NativeAsymmetricKey;
    options: object | undefined;
}

function isBinary(value: unknown): boolean {
    return ArrayBufferIsView(value) || isArrayBuffer(value);
}

function binaryInput(value: unknown, name: string, encoding?: string): Uint8Array {
    if (typeof value === 'string') {
        return bufferFrom(value, encoding);
    }

    if (!isBinary(value)) {
        throw invalidArgType(name, DATA_INPUT, value);
    }

    return nativeBytes(value);
}

function unsupportedKey(): Error {
    return codedError(Error, 'ERR_OSSL_UNSUPPORTED', 'DECODER routines::unsupported');
}

function invalidKeyObjectType(actual: string, expected: string): Error {
    return codedError(
        TypeError,
        'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
        `Invalid key object type ${actual}, expected ${expected}.`,
    );
}

function jwkMember(jwk: object, name: string): string {
    const value = jwk[name];

    return typeof value === 'string' ? value : '';
}

function keyFromJwk(jwk: unknown, name: string): NativeAsymmetricKey {
    validateObject(jwk, name);

    const kty = jwk['kty'];

    if (kty !== 'RSA' && kty !== 'EC' && kty !== 'OKP') {
        throw codedError(TypeError, 'ERR_CRYPTO_INVALID_JWK', 'Invalid JWK "kty" Parameter');
    }

    const names = ['kty', 'crv', 'n', 'e', 'd', 'p', 'q', 'x', 'y'];
    const members: string[] = [];

    for (let index = 0; index < names.length; index++) {
        ArrayPrototypePush(members, jwkMember(jwk, names[index]));
    }

    return asymmetricKeyFromJwk(members);
}

/** Parse key material given as PEM text, DER bytes or a JWK, as createPublicKey() does. */
function parseKeyMaterial(
    material: unknown,
    format: unknown,
    type: unknown,
    encoding: string | undefined,
    purpose: Purpose,
    name: string,
): NativeAsymmetricKey {
    if (format === 'jwk') {
        return keyFromJwk(material, `${name}.key`);
    }

    // Only the `{ key }` object form can reach these errors, so they name `key.key`.
    if (typeof material !== 'string' && !isBinary(material)) {
        throw invalidArgType(
            `${name}.key`,
            purpose === 'public' ? PUBLIC_KEY_INPUT : PRIVATE_KEY_INPUT,
            material,
        );
    }

    if (format === undefined || format === 'pem') {
        const text =
            typeof material === 'string'
                ? material
                : ReflectApply(bufferToString, fromBytes(nativeBytes(material)), ['utf8']);

        return asymmetricKeyFromPem(text);
    }

    if (format !== 'der') {
        throw invalidArgValue(`${name}.format`, format, 'is invalid');
    }

    const publicTypes = type === 'spki' || type === 'pkcs1';
    const privateTypes = type === 'pkcs1' || type === 'pkcs8' || type === 'sec1';

    if (purpose === 'public' ? !publicTypes : !privateTypes) {
        throw invalidArgValue(`${name}.type`, type, 'is invalid');
    }

    return asymmetricKeyFromDer(
        binaryInput(material, `${name}.key`, encoding),
        type as string,
        purpose === 'private',
    );
}

/**
 * Read a key argument, which may be a KeyObject, key material, or an object with a `key`
 * member and options. Public purposes derive the public key from a private key.
 */
function prepareKey(key: unknown, purpose: Purpose, name: string): KeyOptions {
    const fromKeyObject = asymmetricKeyMaterial(key);

    if (fromKeyObject !== undefined) {
        return { native: fromKeyObject, options: undefined };
    }

    if (key instanceof KeyObject) {
        // A secret key cannot be used for an asymmetric operation.
        throw invalidKeyObjectType(key.type, purpose);
    }

    if (typeof key === 'string' || isBinary(key)) {
        return {
            native: parseKeyMaterial(key, undefined, undefined, undefined, purpose, name),
            options: undefined,
        };
    }

    if (typeof key !== 'object' || key === null) {
        throw invalidArgType(
            name,
            purpose === 'public' ? PUBLIC_KEY_INPUT : PRIVATE_KEY_INPUT,
            key,
        );
    }

    const inner = key['key'];
    const innerKey = asymmetricKeyMaterial(inner);

    if (innerKey !== undefined) {
        return { native: innerKey, options: key };
    }

    const encoding = key['encoding'];
    const native = parseKeyMaterial(
        inner,
        key['format'],
        key['type'],
        typeof encoding === 'string' ? encoding : undefined,
        purpose,
        name,
    );

    if (key['passphrase'] !== undefined && asymmetricKeyIsPrivate(native)) {
        throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'Encrypted private keys are not supported');
    }

    return { native, options: key };
}

function requirePrivate(native: NativeAsymmetricKey): NativeAsymmetricKey {
    if (!asymmetricKeyIsPrivate(native)) {
        throw invalidKeyObjectType('public', 'private');
    }

    return native;
}

function publicPart(native: NativeAsymmetricKey): NativeAsymmetricKey {
    return asymmetricKeyIsPrivate(native) ? asymmetricKeyPublic(native) : native;
}

export function createPublicKey(key: unknown): KeyObject {
    const fromKeyObject = asymmetricKeyMaterial(key);

    if (fromKeyObject !== undefined) {
        if (!asymmetricKeyIsPrivate(fromKeyObject)) {
            throw invalidKeyObjectType('public', 'private');
        }

        return asymmetricKeyObject(asymmetricKeyPublic(fromKeyObject));
    }

    return asymmetricKeyObject(publicPart(prepareKey(key, 'public', 'key').native));
}

export function createPrivateKey(key: unknown): KeyObject {
    if (key instanceof KeyObject) {
        throw invalidArgType('key', PRIVATE_KEY_INPUT, key);
    }

    const { native } = prepareKey(key, 'private', 'key');

    if (!asymmetricKeyIsPrivate(native)) {
        throw unsupportedKey();
    }

    return asymmetricKeyObject(native);
}

function digestName(algorithm: unknown): string {
    if (algorithm === undefined || algorithm === null) {
        return '';
    }

    validateString(algorithm, 'algorithm');

    if (digestLength(algorithm) === 0) {
        throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${algorithm}`);
    }

    return algorithm;
}

interface SignatureOptions {
    pss: boolean;
    saltLength: number;
    p1363: boolean;
}

function signatureOptions(options: object | undefined): SignatureOptions {
    let padding: unknown = RSA_PKCS1_PADDING;
    let saltLength: unknown = RSA_PSS_SALTLEN_MAX_SIGN;
    let dsaEncoding: unknown = 'der';

    if (options !== undefined) {
        if (options['padding'] !== undefined) {
            padding = options['padding'];
            validateInt32(padding, 'options.padding');
        }

        if (options['saltLength'] !== undefined) {
            saltLength = options['saltLength'];
            validateInt32(saltLength, 'options.saltLength');
        }

        if (options['dsaEncoding'] !== undefined) {
            dsaEncoding = options['dsaEncoding'];
        }
    }

    if (padding !== RSA_PKCS1_PADDING && padding !== RSA_PKCS1_PSS_PADDING) {
        throw invalidArgValue('options.padding', padding, 'is invalid');
    }

    if (dsaEncoding !== 'der' && dsaEncoding !== 'ieee-p1363') {
        throw invalidArgValue('options.dsaEncoding', dsaEncoding, 'is invalid');
    }

    return {
        pss: padding === RSA_PKCS1_PSS_PADDING,
        saltLength: saltLength as number,
        p1363: dsaEncoding === 'ieee-p1363',
    };
}

// Callback forms report operation failures through the callback, as Node does.
function settle<T>(callback: unknown, work: () => T): T | undefined {
    if (callback === undefined) {
        return work();
    }

    validateFunction(callback, 'callback');

    let result: T;

    try {
        result = work();
    } catch (error) {
        queueNextTick(() => callback(error));

        return undefined;
    }

    queueNextTick(() => callback(null, result));

    return undefined;
}

export function sign(
    algorithm: unknown,
    data: unknown,
    key: unknown,
    callback?: unknown,
): Uint8Array | undefined {
    const digest = digestName(algorithm);
    const bytes = binaryInput(data, 'data');
    const { native, options } = prepareKey(key, 'private', 'key');
    const { pss, saltLength, p1363 } = signatureOptions(options);
    const privateKey = requirePrivate(native);

    return settle(callback, () =>
        fromBytes(asymmetricSign(privateKey, digest, bytes, pss, saltLength, p1363)),
    );
}

export function verify(
    algorithm: unknown,
    data: unknown,
    key: unknown,
    signature: unknown,
    callback?: unknown,
): boolean | undefined {
    const digest = digestName(algorithm);
    const bytes = binaryInput(data, 'data');
    const { native, options } = prepareKey(key, 'public', 'key');
    const { pss, saltLength, p1363 } = signatureOptions(options);
    const signatureBytes = binaryInput(signature, 'signature');

    return settle(callback, () =>
        asymmetricVerify(native, digest, bytes, signatureBytes, pss, saltLength, p1363),
    );
}

function concatenate(chunks: Uint8Array[]): Uint8Array {
    let length = 0;

    for (let index = 0; index < chunks.length; index++) {
        length += TypedArrayLength(chunks[index]);
    }

    const result = new Uint8Array(length);
    let offset = 0;

    for (let index = 0; index < chunks.length; index++) {
        TypedArraySet(result, chunks[index], offset);
        offset += TypedArrayLength(chunks[index]);
    }

    return result;
}

function invalidState(): Error {
    return codedError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Not initialised');
}

function validateSignAlgorithm(algorithm: unknown): string {
    validateString(algorithm, 'algorithm');

    if (digestLength(algorithm) === 0) {
        throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', 'Invalid digest');
    }

    return algorithm;
}

// Node's Sign and Verify are Writable streams. These provide update() and the final call,
// because node:crypto does not depend on node:stream.
class SignatureBuilder {
    algorithm: string;
    chunks: Uint8Array[] = [];
    finished = false;

    constructor(algorithm: unknown) {
        this.algorithm = validateSignAlgorithm(algorithm);
    }

    append(data: unknown, encoding: unknown): void {
        if (this.finished) {
            throw invalidState();
        }

        const name = typeof encoding === 'string' ? encoding : undefined;

        ArrayPrototypePush(this.chunks, copyOf(binaryInput(data, 'data', name)));
    }

    finish(): Uint8Array {
        if (this.finished) {
            throw invalidState();
        }

        this.finished = true;

        return concatenate(this.chunks);
    }
}

function copyOf(bytes: Uint8Array): Uint8Array {
    const copy = new Uint8Array(TypedArrayLength(bytes));

    TypedArraySet(copy, bytes);

    return copy;
}

export class Sign {
    #builder: SignatureBuilder;

    constructor(algorithm: unknown, _options?: unknown) {
        this.#builder = new SignatureBuilder(algorithm);
    }

    update(data: unknown, encoding?: unknown): this {
        this.#builder.append(data, encoding);

        return this;
    }

    sign(privateKey: unknown, outputEncoding?: unknown): Uint8Array | string {
        const data = this.#builder.finish();
        const signature = sign(this.#builder.algorithm, data, privateKey) as Uint8Array;

        if (typeof outputEncoding === 'string' && outputEncoding !== 'buffer') {
            return ReflectApply(bufferToString, signature, [outputEncoding]);
        }

        return signature;
    }
}

export class Verify {
    #builder: SignatureBuilder;

    constructor(algorithm: unknown, _options?: unknown) {
        this.#builder = new SignatureBuilder(algorithm);
    }

    update(data: unknown, encoding?: unknown): this {
        this.#builder.append(data, encoding);

        return this;
    }

    verify(object: unknown, signature: unknown, signatureEncoding?: unknown): boolean {
        const data = this.#builder.finish();
        const encoding = typeof signatureEncoding === 'string' ? signatureEncoding : undefined;
        const signatureBytes = binaryInput(signature, 'signature', encoding);

        return verify(this.#builder.algorithm, data, object, signatureBytes) as boolean;
    }
}

export function createSign(algorithm: unknown, options?: unknown): Sign {
    return new Sign(algorithm, options);
}

export function createVerify(algorithm: unknown, options?: unknown): Verify {
    return new Verify(algorithm, options);
}

interface EncryptionOptions {
    oaep: boolean;
    oaepHash: string;
    oaepLabel: Uint8Array;
}

function encryptionOptions(options: object | undefined): EncryptionOptions {
    let padding: unknown = RSA_PKCS1_OAEP_PADDING;
    let oaepHash: unknown = 'sha1';
    let oaepLabel: Uint8Array = new Uint8Array(0);

    if (options !== undefined) {
        if (options['padding'] !== undefined) {
            padding = options['padding'];
            validateInt32(padding, 'options.padding');
        }

        if (options['oaepHash'] !== undefined) {
            oaepHash = options['oaepHash'];
            validateString(oaepHash, 'key.oaepHash');
        }

        if (options['oaepLabel'] !== undefined) {
            oaepLabel = binaryInput(options['oaepLabel'], 'key.oaepLabel');
        }
    }

    if (padding !== RSA_PKCS1_PADDING && padding !== RSA_PKCS1_OAEP_PADDING) {
        throw codedError(
            Error,
            'ERR_NOT_IMPLEMENTED',
            'Only RSA_PKCS1_PADDING and RSA_PKCS1_OAEP_PADDING are supported',
        );
    }

    if (digestLength(oaepHash as string) === 0) {
        throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${oaepHash}`);
    }

    return {
        oaep: padding === RSA_PKCS1_OAEP_PADDING,
        oaepHash: oaepHash as string,
        oaepLabel,
    };
}

export function publicEncrypt(key: unknown, buffer: unknown): Uint8Array {
    const { native, options } = prepareKey(key, 'public', 'key');
    const { oaep, oaepHash, oaepLabel } = encryptionOptions(options);
    const data = binaryInput(buffer, 'buffer');

    return fromBytes(asymmetricEncrypt(native, data, oaep, oaepHash, oaepLabel));
}

export function privateDecrypt(key: unknown, buffer: unknown): Uint8Array {
    const { native, options } = prepareKey(key, 'private', 'key');
    const { oaep, oaepHash, oaepLabel } = encryptionOptions(options);
    const data = binaryInput(buffer, 'buffer');

    return fromBytes(asymmetricDecrypt(requirePrivate(native), data, oaep, oaepHash, oaepLabel));
}

interface RawEncryptionOptions {
    pkcs1: boolean;
}

function rawEncryptionOptions(options: object | undefined): RawEncryptionOptions {
    let padding: unknown = RSA_PKCS1_PADDING;
    let oaepHash: unknown;
    let oaepLabel: unknown;

    if (options !== undefined) {
        if (options['padding'] !== undefined) {
            padding = options['padding'];
            validateInt32(padding, 'options.padding');
        }

        if (options['oaepHash'] !== undefined) {
            oaepHash = options['oaepHash'];
            validateString(oaepHash, 'key.oaepHash');
        }

        if (options['oaepLabel'] !== undefined) {
            oaepLabel = binaryInput(options['oaepLabel'], 'key.oaepLabel');
        }
    }

    if (padding !== RSA_PKCS1_PADDING && padding !== 3) {
        throw codedError(
            Error,
            'ERR_OSSL_ILLEGAL_OR_UNSUPPORTED_PADDING_MODE',
            'illegal or unsupported padding mode',
        );
    }

    if (oaepHash !== undefined || oaepLabel !== undefined) {
        throw codedError(Error, 'ERR_OSSL_EVP_INVALID_OPERATION', 'invalid operation');
    }

    return { pkcs1: padding === RSA_PKCS1_PADDING };
}

export function publicDecrypt(key: unknown, buffer: unknown): Uint8Array {
    const { native, options } = prepareKey(key, 'public', 'key');
    const { pkcs1 } = rawEncryptionOptions(options);
    const data = binaryInput(buffer, 'buffer');

    return fromBytes(asymmetricPublicDecrypt(native, data, pkcs1));
}

export function privateEncrypt(key: unknown, buffer: unknown): Uint8Array {
    const { native, options } = prepareKey(key, 'private', 'key');
    const requiresPrivate = requirePrivate(native);
    const { pkcs1 } = rawEncryptionOptions(options);
    const data = binaryInput(buffer, 'buffer');

    return fromBytes(asymmetricPrivateEncrypt(requiresPrivate, data, pkcs1));
}

export function diffieHellman(options: unknown, callback?: unknown): Uint8Array | undefined {
    validateObject(options, 'options');

    if (callback !== undefined) {
        validateFunction(callback, 'callback');
    }

    const { privateKey, publicKey } = options as {
        privateKey?: unknown;
        publicKey?: unknown;
    };

    if (privateKey === undefined) {
        throw invalidArgValue('options.privateKey', privateKey, 'is invalid');
    }

    if (publicKey === undefined) {
        throw invalidArgValue('options.publicKey', publicKey, 'is invalid');
    }

    const privateNative = requirePrivate(
        prepareKey(privateKey, 'private', 'options.privateKey').native,
    );
    const publicNative = prepareKey(publicKey, 'public', 'options.publicKey').native;

    if (callback === undefined) {
        return fromBytes(asymmetricDiffieHellman(privateNative, publicNative));
    }

    let secret: Uint8Array;

    try {
        secret = fromBytes(asymmetricDiffieHellman(privateNative, publicNative));
    } catch (error) {
        queueNextTick(() => (callback as Function)(error));

        return undefined;
    }

    queueNextTick(() => (callback as Function)(null, secret));

    return undefined;
}

interface KeyPairSpec {
    type: string;
    modulusLength: number;
    publicExponent: Uint8Array;
    namedCurve: string;
    publicKeyEncoding: object | undefined;
    privateKeyEncoding: object | undefined;
}

function exponentBytes(exponent: number): Uint8Array {
    const bytes: number[] = [];
    let value = exponent;

    while (value > 0) {
        ArrayPrototypePush(bytes, value % 256);
        value = (value - (value % 256)) / 256;
    }

    const result = new Uint8Array(bytes.length);

    for (let index = 0; index < bytes.length; index++) {
        result[index] = bytes[bytes.length - 1 - index];
    }

    return result;
}

function keyEncoding(
    options: object | undefined,
    name: string,
    isPrivate: boolean,
): object | undefined {
    const encoding = options?.[name];

    if (encoding === undefined) {
        return undefined;
    }

    validateObject(encoding, `options.${name}`);
    validateKeyEncoding(encoding, isPrivate, undefined, `options.${name}`);

    return encoding;
}

function keyPairSpec(type: unknown, options: unknown): KeyPairSpec {
    validateString(type, 'type');

    for (let index = 0; index < UNSUPPORTED_KEY_TYPES.length; index++) {
        if (UNSUPPORTED_KEY_TYPES[index] === type) {
            throw codedError(
                Error,
                'ERR_NOT_IMPLEMENTED',
                `crypto.generateKeyPair does not support ${type} keys`,
            );
        }
    }

    if (type !== 'rsa' && type !== 'ec' && type !== 'ed25519' && type !== 'x25519') {
        throw invalidArgValue('type', type, 'must be a supported key type');
    }

    if ((type !== 'ed25519' && type !== 'x25519') || options !== undefined) {
        validateObject(options, 'options');
    }

    const settings = options as object | undefined;
    let modulusLength = 0;
    let publicExponent = 0x10001;
    let namedCurve = '';

    if (type === 'rsa') {
        modulusLength = settings!['modulusLength'];
        validateUint32(modulusLength, 'options.modulusLength');

        if (settings!['publicExponent'] !== undefined) {
            publicExponent = settings!['publicExponent'];
            validateUint32(publicExponent, 'options.publicExponent');
        }
    }

    if (type === 'ec') {
        namedCurve = settings!['namedCurve'];
        validateString(namedCurve, 'options.namedCurve');
    }

    return {
        type,
        modulusLength,
        publicExponent: exponentBytes(publicExponent),
        namedCurve,
        publicKeyEncoding: keyEncoding(settings, 'publicKeyEncoding', false),
        privateKeyEncoding: keyEncoding(settings, 'privateKeyEncoding', true),
    };
}

function encodeKey(key: KeyObject, encoding: object | undefined): unknown {
    if (encoding === undefined) {
        return key;
    }

    return (key as KeyObject & { export(options: object): unknown }).export(encoding);
}

interface KeyPair {
    publicKey: unknown;
    privateKey: unknown;
}

function keyPair(spec: KeyPairSpec, native: NativeAsymmetricKey): KeyPair {
    const privateKey = asymmetricKeyObject(native);
    const publicKey = asymmetricKeyObject(asymmetricKeyPublic(native));

    return {
        publicKey: encodeKey(publicKey, spec.publicKeyEncoding),
        privateKey: encodeKey(privateKey, spec.privateKeyEncoding),
    };
}

export function generateKeyPairSync(type: unknown, options?: unknown): KeyPair {
    const spec = keyPairSpec(type, options);
    const native = asymmetricGenerate(
        spec.type,
        spec.modulusLength,
        spec.publicExponent,
        spec.namedCurve,
    );

    return keyPair(spec, native);
}

export function generateKeyPair(type: unknown, options: unknown, callback?: unknown): void {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }

    validateFunction(callback, 'callback');

    const spec = keyPairSpec(type, options);
    const pending = asymmetricGenerateAsync(
        spec.type,
        spec.modulusLength,
        spec.publicExponent,
        spec.namedCurve,
    );

    PromisePrototypeThen(
        pending,
        (native: NativeAsymmetricKey) => {
            let pair: KeyPair;

            try {
                pair = keyPair(spec, native);
            } catch (error) {
                callback(error);

                return;
            }

            callback(null, pair.publicKey, pair.privateKey);
        },
        (error: unknown) => callback(error),
    );
}

// Node promisifies generateKeyPair() to a promise of `{ publicKey, privateKey }`.
ObjectDefineProperty(generateKeyPair, SymbolFor('nodejs.util.promisify.custom'), {
    value: function generateKeyPairPromise(type: unknown, options?: unknown): Promise<KeyPair> {
        return new PromiseCtor((resolve, reject) => {
            generateKeyPair(
                type,
                options,
                (error: unknown, publicKey: unknown, privateKey: unknown) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve({ publicKey, privateKey });
                    }
                },
            );
        });
    },
    configurable: true,
});
