// Elliptic-curve Diffie-Hellman for node:crypto.
import {
    ecdhComputeSecret,
    ecdhConvertKey,
    ecdhCreate,
    ecdhGenerateKeys,
    ecdhGetPrivateKey,
    ecdhGetPublicKey,
    ecdhSetPrivateKey,
    ecdhSetPublicKey,
} from 'tuki:crypto/ops';
import type { NativeEcdh } from 'tuki:crypto/ops';
import { primordials } from 'tuki:core/primordials';
import { bufferFrom, bufferToString, fromBytes } from 'tuki:node/buffer';
import { codedError, invalidArgType, validateString } from 'tuki:node/errors';
import { isArrayBuffer, nativeBytes } from 'tuki:encoding/bytes';

const { String, TypeError, ArrayBufferIsView, ReflectApply } = primordials;

const BINARY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';

function decode(value: Uint8Array, encoding?: unknown): Uint8Array | string {
    if (encoding && encoding !== 'buffer') {
        return ReflectApply(bufferToString, fromBytes(value), [String(encoding)]);
    }

    return fromBytes(value);
}

function keyBytes(value: unknown, encoding: unknown, name = 'key'): Uint8Array {
    if (typeof value === 'string') {
        if (encoding && encoding !== 'buffer') {
            return bufferFrom(value, String(encoding));
        }

        return bufferFrom(value);
    }

    if (!ArrayBufferIsView(value) && !isArrayBuffer(value)) {
        throw invalidArgType(name, BINARY_INPUT, value);
    }

    return nativeBytes(value);
}

function pointFormat(format: unknown): string {
    if (format) {
        if (format === 'compressed') {
            return 'compressed';
        }

        if (format === 'hybrid') {
            return 'hybrid';
        }

        if (format !== 'uncompressed') {
            throw codedError(
                TypeError,
                'ERR_CRYPTO_ECDH_INVALID_FORMAT',
                `Invalid ECDH format: ${String(format)}`,
            );
        }
    }

    return 'uncompressed';
}

export class ECDH {
    #handle: NativeEcdh;

    constructor(curve: unknown) {
        validateString(curve, 'curve');
        this.#handle = ecdhCreate(curve);
    }

    generateKeys(encoding?: unknown, format?: unknown): Uint8Array | string {
        ecdhGenerateKeys(this.#handle);

        return this.getPublicKey(encoding, format);
    }

    getPublicKey(encoding?: unknown, format?: unknown): Uint8Array | string {
        const selected = pointFormat(format);
        const publicKey = ecdhGetPublicKey(this.#handle, selected);

        return decode(publicKey, encoding);
    }

    getPrivateKey(encoding?: unknown): Uint8Array | string {
        const privateKey = ecdhGetPrivateKey(this.#handle);

        return decode(privateKey, encoding);
    }

    setPrivateKey(key: unknown, encoding?: unknown): this {
        ecdhSetPrivateKey(this.#handle, keyBytes(key, encoding));

        return this;
    }

    setPublicKey(key: unknown, encoding?: unknown): this {
        ecdhSetPublicKey(this.#handle, keyBytes(key, encoding));

        return this;
    }

    computeSecret(
        key: unknown,
        inputEncoding?: unknown,
        outputEncoding?: unknown,
    ): Uint8Array | string {
        const other = keyBytes(key, inputEncoding);
        const secret = ecdhComputeSecret(this.#handle, other);

        return decode(secret, outputEncoding);
    }

    static convertKey(
        key: unknown,
        curve: unknown,
        inputEncoding?: unknown,
        outputEncoding?: unknown,
        format?: unknown,
    ): Uint8Array | string {
        validateString(curve, 'curve');
        const bytes = keyBytes(key, inputEncoding);
        const selected = pointFormat(format);
        const converted = ecdhConvertKey(bytes, curve, selected);

        return decode(converted, outputEncoding);
    }
}

export function createECDH(curve: unknown): ECDH {
    return new ECDH(curve);
}
