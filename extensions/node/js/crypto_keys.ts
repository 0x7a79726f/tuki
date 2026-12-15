// Node's KeyObject API. Only secret keys are supported because Tuki has no asymmetric
// cryptography or Node cipher objects yet. The unsupported functions exist so that
// packages which reference them at load time, such as `promisify(crypto.generateKeyPair)`
// in jose, still load. They throw ERR_NOT_IMPLEMENTED when called.
import { randomBytes as nativeRandomBytes } from 'tuki:crypto/ops';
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
    Error,
    Uint8Array,
    ArrayBufferIsView,
    MathFloor,
    ObjectDefineProperty,
    ReflectApply,
    SymbolToStringTag,
    TypedArraySet,
} = primordials;

const SECRET_KEY_INPUT = 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView';

let isKeyObjectValue: (value: unknown) => boolean;
let secretKeyBytes: (key: SecretKeyObject) => Uint8Array;

// Only this module can create the handle, so user code cannot construct keys directly.
class SecretKeyHandle {
    readonly bytes: Uint8Array;

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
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

        if (!(handle instanceof SecretKeyHandle) || type !== 'secret') {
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

        if (other.type !== this.#type || this.#type !== 'secret') {
            return false;
        }

        const left = secretKeyBytes(this as unknown as SecretKeyObject);
        const right = secretKeyBytes(other as SecretKeyObject);

        if (left.length !== right.length) {
            return false;
        }

        let difference = 0;

        for (let index = 0; index < left.length; index++) {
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
        return this.#bytes.length;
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

function copyBytes(source: Uint8Array): Uint8Array {
    const copy = new Uint8Array(source.length);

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

export function generateKeyPair(): void {
    notImplemented('generateKeyPair');
}

export function generateKeyPairSync(): never {
    notImplemented('generateKeyPairSync');
}

export function createPublicKey(): never {
    notImplemented('createPublicKey');
}

export function createPrivateKey(): never {
    notImplemented('createPrivateKey');
}

export function sign(): never {
    notImplemented('sign');
}

export function verify(): never {
    notImplemented('verify');
}

export function createSign(): never {
    notImplemented('createSign');
}

export function createVerify(): never {
    notImplemented('createVerify');
}

export function publicEncrypt(): never {
    notImplemented('publicEncrypt');
}

export function publicDecrypt(): never {
    notImplemented('publicDecrypt');
}

export function privateEncrypt(): never {
    notImplemented('privateEncrypt');
}

export function privateDecrypt(): never {
    notImplemented('privateDecrypt');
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

// Empty because none of the curves or ciphers can be used through node:crypto.
export function getCurves(): string[] {
    return [];
}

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
