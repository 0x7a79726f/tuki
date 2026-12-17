// Node's KeyObject classes for secret, RSA, EC and Ed25519 keys. Diffie-Hellman, ECDH,
// raw RSA and cipher functions are not implemented. They exist so that packages which
// reference them while loading still load, and they throw ERR_NOT_IMPLEMENTED when called.
import {
    asymmetricKeyCurve,
    asymmetricKeyEquals,
    asymmetricKeyExportDer,
    asymmetricKeyExportJwk,
    asymmetricKeyExportPem,
    asymmetricKeyIsPrivate,
    asymmetricKeyModulusLength,
    asymmetricKeyPublicExponent,
    asymmetricKeyType,
    randomBytes as nativeRandomBytes,
} from 'tuki:crypto/ops';
import type { NativeAsymmetricKey } from 'tuki:crypto/ops';
import { bufferFrom, bufferToString, fromBytes } from 'tuki:node/buffer';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateFunction,
    validateInteger,
    validateNumber,
    validateObject,
    validateString,
} from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { registerKeyObjectBrand } from 'tuki:node/util-brands';
import { isArrayBuffer, nativeBytes } from 'tuki:encoding/bytes';
import { primordials } from 'tuki:core/primordials';

const {
    BigInt,
    Error,
    Uint8Array,
    ArrayBufferIsView,
    MathFloor,
    ObjectDefineProperty,
    ReflectApply,
    SymbolToStringTag,
    TypedArraySet,
    TypedArrayLength,
} = primordials;

const SECRET_KEY_INPUT = 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView';

let isKeyObjectValue: (value: unknown) => boolean;
let secretKeyBytes: (key: SecretKeyObject) => Uint8Array;
let nativeKeyOf: (key: AsymmetricKeyObject) => NativeAsymmetricKey;

// Only this module can create handles, so user code cannot construct keys directly.
class SecretKeyHandle {
    readonly bytes: Uint8Array;

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
    }
}

class AsymmetricKeyHandle {
    readonly native: NativeAsymmetricKey;

    constructor(native: NativeAsymmetricKey) {
        this.native = native;
    }
}

export class KeyObject {
    #type: string;

    static {
        isKeyObjectValue = (value) => typeof value === 'object' && value !== null && #type in value;
    }

    constructor(type: unknown, handle: unknown) {
        if (type !== 'secret' && type !== 'public' && type !== 'private') {
            throw invalidArgValue('type', type, 'is invalid');
        }

        const secret = handle instanceof SecretKeyHandle;
        const asymmetric = handle instanceof AsymmetricKeyHandle;

        if ((type === 'secret' && !secret) || (type !== 'secret' && !asymmetric)) {
            throw invalidArgType('handle', 'of type object', handle);
        }

        this.#type = type;
    }

    get type(): string {
        return this.#type;
    }

    equals(otherKeyObject: unknown): boolean {
        if (!isKeyObjectValue(otherKeyObject)) {
            throw invalidArgType('otherKeyObject', 'an instance of KeyObject', otherKeyObject);
        }

        const other = otherKeyObject as KeyObject;

        if (other.type !== this.#type) {
            return false;
        }

        if (this.#type !== 'secret') {
            return asymmetricKeyEquals(
                nativeKeyOf(this as unknown as AsymmetricKeyObject),
                nativeKeyOf(other as AsymmetricKeyObject),
            );
        }

        const left = secretKeyBytes(this as unknown as SecretKeyObject);
        const right = secretKeyBytes(other as SecretKeyObject);

        const length = TypedArrayLength(left);

        if (length !== TypedArrayLength(right)) {
            return false;
        }

        let difference = 0;

        for (let index = 0; index < length; index++) {
            difference |= left[index] ^ right[index];
        }

        return difference === 0;
    }
}

// Registered here rather than at bootstrap so node:crypto stays lazy. No KeyObject can
// exist before this module loads.
registerKeyObjectBrand(isKeyObjectValue);

ObjectDefineProperty(KeyObject.prototype, SymbolToStringTag, {
    value: 'KeyObject',
    configurable: true,
});

class SecretKeyObject extends KeyObject {
    #bytes: Uint8Array;

    static {
        secretKeyBytes = (key) => key.#bytes;
    }

    constructor(handle: SecretKeyHandle) {
        super('secret', handle);
        this.#bytes = handle.bytes;
    }

    get symmetricKeySize(): number {
        return TypedArrayLength(this.#bytes);
    }

    export(options?: unknown): Uint8Array | { kty: string; k: string } {
        let format: unknown;

        if (options !== undefined) {
            validateObject(options, 'options');
            format = options['format'];
        }

        if (format === 'jwk') {
            const k = ReflectApply(bufferToString, fromBytes(this.#bytes), ['base64url']);

            return { kty: 'oct', k };
        }

        if (format !== undefined && format !== 'buffer') {
            throw invalidArgValue(
                'options.format',
                format,
                "must be one of: undefined, 'buffer', 'jwk'",
            );
        }

        return fromBytes(copyBytes(this.#bytes));
    }
}

type JwkObject = Record<string, string>;

function exportJwk(native: NativeAsymmetricKey): JwkObject {
    const members = asymmetricKeyExportJwk(native);
    const jwk: JwkObject = {};

    for (let index = 0; index < members.length; index += 2) {
        jwk[members[index]] = members[index + 1];
    }

    return jwk;
}

function bigIntFromBytes(bytes: Uint8Array): bigint {
    let value = BigInt(0);

    const length = TypedArrayLength(bytes);

    for (let index = 0; index < length; index++) {
        value = value * BigInt(256) + BigInt(bytes[index]);
    }

    return value;
}

const PUBLIC_ENCODINGS = ['spki', 'pkcs1'];
const PRIVATE_ENCODINGS = ['pkcs1', 'pkcs8', 'sec1'];

/**
 * Validate a `{ format, type }` key encoding as Node's `parseKeyEncoding` does. `name` is the
 * option path used in error messages, such as `options` or `options.publicKeyEncoding`.
 */
export function validateKeyEncoding(
    encoding: object,
    isPrivate: boolean,
    keyType: string | undefined,
    name: string,
): void {
    const format = encoding['format'];

    if (format === 'jwk') {
        return;
    }

    if (format !== 'pem' && format !== 'der') {
        throw invalidArgValue(`${name}.format`, format, 'is invalid');
    }

    const type = encoding['type'];
    const allowed = isPrivate ? PRIVATE_ENCODINGS : PUBLIC_ENCODINGS;
    let known = false;

    for (let index = 0; index < allowed.length; index++) {
        if (allowed[index] === type) {
            known = true;
        }
    }

    if (!known) {
        throw invalidArgValue(`${name}.type`, type, 'is invalid');
    }

    if (keyType !== undefined && type === 'pkcs1' && keyType !== 'rsa') {
        throw codedError(
            Error,
            'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS',
            'The selected key encoding pkcs1 can only be used for RSA keys.',
        );
    }

    if (keyType !== undefined && type === 'sec1' && keyType !== 'ec') {
        throw codedError(
            Error,
            'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS',
            'The selected key encoding sec1 can only be used for EC keys.',
        );
    }

    if (isPrivate && (encoding['cipher'] !== undefined || encoding['passphrase'] !== undefined)) {
        throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'Encrypting private keys is not supported');
    }
}

class AsymmetricKeyObject extends KeyObject {
    #native: NativeAsymmetricKey;

    static {
        nativeKeyOf = (key) => key.#native;
    }

    constructor(type: string, handle: AsymmetricKeyHandle) {
        super(type, handle);
        this.#native = handle.native;
    }

    get asymmetricKeyType(): string {
        return asymmetricKeyType(this.#native);
    }

    get asymmetricKeyDetails(): Record<string, unknown> {
        const keyType = asymmetricKeyType(this.#native);

        if (keyType === 'rsa') {
            return {
                modulusLength: asymmetricKeyModulusLength(this.#native),
                publicExponent: bigIntFromBytes(asymmetricKeyPublicExponent(this.#native)),
            };
        }

        if (keyType === 'ec') {
            return { namedCurve: asymmetricKeyCurve(this.#native) };
        }

        return {};
    }

    export(options?: unknown): string | Uint8Array | JwkObject {
        validateObject(options, 'options');

        const isPrivate = this.type === 'private';

        validateKeyEncoding(options, isPrivate, asymmetricKeyType(this.#native), 'options');

        const format = options['format'];

        if (format === 'jwk') {
            return exportJwk(this.#native);
        }

        if (format === 'pem') {
            return asymmetricKeyExportPem(this.#native, options['type']);
        }

        return fromBytes(asymmetricKeyExportDer(this.#native, options['type']));
    }
}

class PublicKeyObject extends AsymmetricKeyObject {
    constructor(handle: AsymmetricKeyHandle) {
        super('public', handle);
    }
}

class PrivateKeyObject extends AsymmetricKeyObject {
    constructor(handle: AsymmetricKeyHandle) {
        super('private', handle);
    }
}

/** Wrap a native key in the KeyObject class that matches its type. */
export function asymmetricKeyObject(native: NativeAsymmetricKey): KeyObject {
    const handle = new AsymmetricKeyHandle(native);

    if (asymmetricKeyIsPrivate(native)) {
        return new PrivateKeyObject(handle);
    }

    return new PublicKeyObject(handle);
}

/** The native key of a public or private KeyObject, or undefined for any other value. */
export function asymmetricKeyMaterial(value: unknown): NativeAsymmetricKey | undefined {
    if (!isKeyObjectValue(value) || (value as KeyObject).type === 'secret') {
        return undefined;
    }

    return nativeKeyOf(value as AsymmetricKeyObject);
}

function copyBytes(source: Uint8Array): Uint8Array {
    const copy = new Uint8Array(TypedArrayLength(source));

    TypedArraySet(copy, source);

    return copy;
}

function secretKey(bytes: Uint8Array): SecretKeyObject {
    return new SecretKeyObject(new SecretKeyHandle(bytes));
}

/** Returns the bytes of a secret KeyObject, or undefined for any other value. */
export function secretKeyMaterial(value: unknown): Uint8Array | undefined {
    if (!isKeyObjectValue(value) || (value as KeyObject).type !== 'secret') {
        return undefined;
    }

    return secretKeyBytes(value as SecretKeyObject);
}

export function createSecretKey(key: unknown, encoding?: string): KeyObject {
    if (typeof key === 'string') {
        return secretKey(bufferFrom(key, encoding));
    }

    if (!ArrayBufferIsView(key) && !isArrayBuffer(key)) {
        throw invalidArgType('key', SECRET_KEY_INPUT, key);
    }

    return secretKey(copyBytes(nativeBytes(key)));
}

function secretKeyLength(type: unknown, options: unknown): number {
    validateString(type, 'type');
    validateObject(options, 'options');

    const length = options['length'];

    if (type === 'hmac') {
        validateInteger(length, 'options.length', 8, 2147483647);

        return MathFloor((length as number) / 8);
    }

    if (type === 'aes') {
        validateNumber(length, 'options.length');

        if (length !== 128 && length !== 192 && length !== 256) {
            throw invalidArgValue('options.length', length, 'must be one of: 128, 192, 256');
        }

        return length / 8;
    }

    throw invalidArgValue('type', type, 'must be a supported key type');
}

export function generateKeySync(type: unknown, options: unknown): KeyObject {
    return secretKey(nativeRandomBytes(secretKeyLength(type, options)));
}

export function generateKey(
    type: unknown,
    options: unknown,
    callback: (error: Error | null, key?: KeyObject) => void,
): void {
    const length = secretKeyLength(type, options);

    validateFunction(callback, 'callback');

    const key = secretKey(nativeRandomBytes(length));

    queueNextTick(() => callback(null, key));
}

function notImplemented(name: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', `crypto.${name} is not implemented`);
}

export function publicDecrypt(): never {
    notImplemented('publicDecrypt');
}

export function privateEncrypt(): never {
    notImplemented('privateEncrypt');
}

export function diffieHellman(): never {
    notImplemented('diffieHellman');
}

export function createECDH(): never {
    notImplemented('createECDH');
}

export function createDiffieHellman(): never {
    notImplemented('createDiffieHellman');
}

export function getDiffieHellman(): never {
    notImplemented('getDiffieHellman');
}

export function createCipheriv(): never {
    notImplemented('createCipheriv');
}

export function createDecipheriv(): never {
    notImplemented('createDecipheriv');
}

/** The curves that EC keys can use, by their OpenSSL names. */
export function getCurves(): string[] {
    return ['prime256v1', 'secp384r1', 'secp521r1'];
}

// Empty because no cipher can be used through node:crypto.
export function getCiphers(): string[] {
    return [];
}

// Values from OpenSSL, as Node exposes them. Packages read these when choosing padding.
export const constants: Record<string, number> = {
    __proto__: null,
    DH_CHECK_P_NOT_SAFE_PRIME: 2,
    DH_CHECK_P_NOT_PRIME: 1,
    DH_UNABLE_TO_CHECK_GENERATOR: 4,
    DH_NOT_SUITABLE_GENERATOR: 8,
    RSA_PKCS1_PADDING: 1,
    RSA_SSLV23_PADDING: 2,
    RSA_NO_PADDING: 3,
    RSA_PKCS1_OAEP_PADDING: 4,
    RSA_X931_PADDING: 5,
    RSA_PKCS1_PSS_PADDING: 6,
    RSA_PSS_SALTLEN_DIGEST: -1,
    RSA_PSS_SALTLEN_MAX_SIGN: -2,
    RSA_PSS_SALTLEN_AUTO: -2,
    POINT_CONVERSION_COMPRESSED: 2,
    POINT_CONVERSION_UNCOMPRESSED: 4,
    POINT_CONVERSION_HYBRID: 6,
} as Record<string, number>;
