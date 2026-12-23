// Symmetric ciphers and cipher introspection for node:crypto.
import {
    cipherCreate,
    cipherFinal,
    cipherGetAuthTag,
    cipherSetAad,
    cipherSetAuthTag,
    cipherSetAutoPadding,
    cipherUpdate,
} from 'tuki:crypto/ops';
import type { NativeCipher } from 'tuki:crypto/ops';
import { commonjsBuiltin } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';
import { bufferFrom, fromBytes } from 'tuki:node/buffer';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateInt32,
    validateObject,
    validateString,
} from 'tuki:node/errors';
import { secretKeyMaterial } from 'tuki:node-crypto/keys';
import { isKeyObject } from 'tuki:node/util-brands';
import { isArrayBuffer, nativeBytes } from 'tuki:encoding/bytes';

const {
    Error,
    String,
    TypeError,
    ArrayBufferIsView,
    StringPrototypeToLowerCase,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
} = primordials;

const BINARY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
const KEY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, ' +
    'or CryptoKey';

interface CipherInfo {
    mode: string;
    name: string;
    nid: number;
    blockSize?: number;
    ivLength?: number;
    keyLength: number;
}

const cipherTable: Record<string, CipherInfo> = {
    __proto__: null,
    'aes-128-cbc': {
        mode: 'cbc',
        name: 'aes-128-cbc',
        nid: 419,
        blockSize: 16,
        ivLength: 16,
        keyLength: 16,
    },
    'aes-192-cbc': {
        mode: 'cbc',
        name: 'aes-192-cbc',
        nid: 423,
        blockSize: 16,
        ivLength: 16,
        keyLength: 24,
    },
    'aes-256-cbc': {
        mode: 'cbc',
        name: 'aes-256-cbc',
        nid: 427,
        blockSize: 16,
        ivLength: 16,
        keyLength: 32,
    },
    'aes-128-ctr': {
        mode: 'ctr',
        name: 'aes-128-ctr',
        nid: 904,
        blockSize: 1,
        ivLength: 16,
        keyLength: 16,
    },
    'aes-192-ctr': {
        mode: 'ctr',
        name: 'aes-192-ctr',
        nid: 905,
        blockSize: 1,
        ivLength: 16,
        keyLength: 24,
    },
    'aes-256-ctr': {
        mode: 'ctr',
        name: 'aes-256-ctr',
        nid: 906,
        blockSize: 1,
        ivLength: 16,
        keyLength: 32,
    },
    'aes-128-gcm': {
        mode: 'gcm',
        name: 'id-aes128-gcm',
        nid: 895,
        blockSize: 1,
        ivLength: 12,
        keyLength: 16,
    },
    'aes-192-gcm': {
        mode: 'gcm',
        name: 'id-aes192-gcm',
        nid: 898,
        blockSize: 1,
        ivLength: 12,
        keyLength: 24,
    },
    'aes-256-gcm': {
        mode: 'gcm',
        name: 'id-aes256-gcm',
        nid: 901,
        blockSize: 1,
        ivLength: 12,
        keyLength: 32,
    },
    'aes-128-ecb': { mode: 'ecb', name: 'aes-128-ecb', nid: 418, blockSize: 16, keyLength: 16 },
    'aes-192-ecb': { mode: 'ecb', name: 'aes-192-ecb', nid: 422, blockSize: 16, keyLength: 24 },
    'aes-256-ecb': { mode: 'ecb', name: 'aes-256-ecb', nid: 426, blockSize: 16, keyLength: 32 },
    'aes-128-cfb': {
        mode: 'cfb',
        name: 'aes-128-cfb',
        nid: 421,
        blockSize: 1,
        ivLength: 16,
        keyLength: 16,
    },
    'aes-192-cfb': {
        mode: 'cfb',
        name: 'aes-192-cfb',
        nid: 425,
        blockSize: 1,
        ivLength: 16,
        keyLength: 24,
    },
    'aes-256-cfb': {
        mode: 'cfb',
        name: 'aes-256-cfb',
        nid: 429,
        blockSize: 1,
        ivLength: 16,
        keyLength: 32,
    },
    'aes-128-ofb': {
        mode: 'ofb',
        name: 'aes-128-ofb',
        nid: 420,
        blockSize: 1,
        ivLength: 16,
        keyLength: 16,
    },
    'aes-192-ofb': {
        mode: 'ofb',
        name: 'aes-192-ofb',
        nid: 424,
        blockSize: 1,
        ivLength: 16,
        keyLength: 24,
    },
    'aes-256-ofb': {
        mode: 'ofb',
        name: 'aes-256-ofb',
        nid: 428,
        blockSize: 1,
        ivLength: 16,
        keyLength: 32,
    },
    'chacha20-poly1305': {
        mode: 'stream',
        name: 'chacha20-poly1305',
        nid: 1018,
        ivLength: 12,
        keyLength: 32,
    },
};

const cipherNames = [
    'aes-128-cbc',
    'aes-192-cbc',
    'aes-256-cbc',
    'aes-128-ctr',
    'aes-192-ctr',
    'aes-256-ctr',
    'aes-128-gcm',
    'aes-192-gcm',
    'aes-256-gcm',
    'aes-128-ecb',
    'aes-192-ecb',
    'aes-256-ecb',
    'aes-128-cfb',
    'aes-192-cfb',
    'aes-256-cfb',
    'aes-128-ofb',
    'aes-192-ofb',
    'aes-256-ofb',
    'chacha20-poly1305',
    'aes128',
    'aes192',
    'aes256',
];

const cipherAliases: Record<string, string> = {
    __proto__: null,
    aes128: 'aes-128-cbc',
    aes192: 'aes-192-cbc',
    aes256: 'aes-256-cbc',
};

const handles = new WeakMap<object, NativeCipher>();
const decoders = new WeakMap<object, Decoder>();

interface Decoder {
    encoding: string;
    write(data: Uint8Array): string;
    end(data: Uint8Array): string;
}

function normalizeEncoding(encoding: unknown): string | undefined {
    if (typeof encoding !== 'string') {
        return undefined;
    }

    const lower = StringPrototypeToLowerCase(encoding);

    if (lower === 'utf-8') {
        return 'utf8';
    }

    if (lower === 'ucs2' || lower === 'ucs-2' || lower === 'utf16le' || lower === 'utf-16le') {
        return 'utf16le';
    }

    if (lower === 'binary') {
        return 'latin1';
    }

    for (let index = 0; index < knownEncodings.length; index++) {
        if (knownEncodings[index] === lower) {
            return lower;
        }
    }

    return undefined;
}

const knownEncodings = ['utf8', 'utf16le', 'latin1', 'base64', 'base64url', 'hex', 'ascii'];

function getArrayBufferOrView(value: unknown, name: string, encoding?: string): Uint8Array {
    if (typeof value === 'string') {
        if (encoding && encoding !== 'buffer') {
            const normalized = normalizeEncoding(encoding);

            if (normalized === undefined) {
                throw codedError(
                    TypeError,
                    'ERR_UNKNOWN_ENCODING',
                    `Unknown encoding: ${encoding}`,
                );
            }

            return bufferFrom(value, normalized);
        }

        return bufferFrom(value);
    }

    if (!ArrayBufferIsView(value) && !isArrayBuffer(value)) {
        throw invalidArgType(name, BINARY_INPUT, value);
    }

    return nativeBytes(value);
}

function prepareSecretKey(key: unknown, encoding: string | undefined): Uint8Array {
    const keyObjectBytes = secretKeyMaterial(key);

    if (keyObjectBytes !== undefined) {
        return keyObjectBytes;
    }

    if (isKeyObject(key)) {
        throw codedError(
            TypeError,
            'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
            `Invalid key object type ${(key as { type: string }).type}, expected secret.`,
        );
    }

    if (typeof key !== 'string' && !ArrayBufferIsView(key) && !isArrayBuffer(key)) {
        throw invalidArgType('key', KEY_INPUT, key);
    }

    return getArrayBufferOrView(key, 'key', encoding);
}

function getStringOption(options: unknown, key: string): string | undefined {
    if (options === undefined || options === null) {
        return undefined;
    }

    const value = (options as Record<string, unknown>)[key];

    if (value === undefined || value === null) {
        return undefined;
    }

    validateString(value, `options.${key}`);

    return value;
}

function getUIntOption(options: unknown, key: string): number {
    if (options === undefined || options === null) {
        return -1;
    }

    const value = (options as Record<string, unknown>)[key];

    if (value === undefined || value === null) {
        return -1;
    }

    if (typeof value !== 'number' || (value as number) >>> 0 !== value) {
        throw invalidArgValue(`options.${key}`, value, 'is invalid');
    }

    return (value as number) + 0;
}

function invalidState(operation?: string): Error {
    return codedError(
        Error,
        'ERR_CRYPTO_INVALID_STATE',
        operation === undefined ? 'Invalid state' : `Invalid state for operation ${operation}`,
    );
}

let StringDecoderConstructor: (new (encoding?: string) => Decoder) | undefined;

function getDecoder(current: Decoder | undefined, encoding: unknown): Decoder {
    const normalized = normalizeEncoding(encoding);

    if (normalized === undefined) {
        throw codedError(
            TypeError,
            'ERR_UNKNOWN_ENCODING',
            `Unknown encoding: ${String(encoding)}`,
        );
    }

    if (current === undefined) {
        if (StringDecoderConstructor === undefined) {
            StringDecoderConstructor = commonjsBuiltin('node:string_decoder')
                .StringDecoder as unknown as new (encoding?: string) => Decoder;
        }

        return new StringDecoderConstructor!(String(encoding));
    }

    if (current.encoding !== normalized) {
        throw invalidArgValue(
            'outputEncoding',
            encoding,
            `cannot be changed from '${current.encoding}'`,
        );
    }

    return current;
}

function cipherUpdateInput(data: unknown, inputEncoding: unknown): Uint8Array {
    if (typeof data === 'string') {
        if (
            typeof inputEncoding === 'string' &&
            StringPrototypeToLowerCase(inputEncoding) === 'hex' &&
            data.length % 2 !== 0
        ) {
            throw invalidArgValue(
                'encoding',
                inputEncoding,
                `is invalid for data of length ${data.length}`,
            );
        }

        if (typeof inputEncoding === 'string') {
            const normalized = normalizeEncoding(inputEncoding);

            if (normalized !== undefined) {
                return bufferFrom(data, normalized);
            }
        }

        // Node ignores unknown input encodings and treats the string as UTF-8.
        return bufferFrom(data);
    }

    if (!ArrayBufferIsView(data)) {
        throw invalidArgType('data', ['string', 'Buffer', 'TypedArray', 'DataView'], data);
    }

    return nativeBytes(data);
}

function createCipherWithIV(
    cipher: unknown,
    key: unknown,
    iv: unknown,
    options: unknown,
    encrypt: boolean,
): NativeCipher {
    validateString(cipher, 'cipher');

    const encoding = getStringOption(options, 'encoding');
    const keyBytes = prepareSecretKey(key, encoding);
    let ivBytes: Uint8Array | null = null;

    if (iv !== null) {
        if (iv === undefined) {
            throw invalidArgType('iv', BINARY_INPUT, iv);
        }

        ivBytes = getArrayBufferOrView(iv, 'iv');
    }

    const authTagLength = getUIntOption(options, 'authTagLength');

    return cipherCreate(
        encrypt,
        cipher,
        keyBytes,
        ivBytes === null ? undefined : ivBytes,
        authTagLength,
    );
}

function handleOf(instance: object): NativeCipher {
    const handle = WeakMapPrototypeGet(handles, instance);

    if (handle === undefined) {
        throw codedError(TypeError, 'ERR_CRYPTO_INVALID_THIS', 'Invalid invocation');
    }

    return handle as NativeCipher;
}

class CipherBase {
    constructor(handle: NativeCipher) {
        WeakMapPrototypeSet(handles, this, handle);
    }

    update(data: unknown, inputEncoding?: unknown, outputEncoding?: unknown): Uint8Array | string {
        const bytes = cipherUpdateInput(data, inputEncoding);
        const output = cipherUpdate(handleOf(this), bytes);

        return writeOutput(this, outputEncoding, output, false);
    }

    final(outputEncoding?: unknown): Uint8Array | string {
        const output = cipherFinal(handleOf(this));

        return writeOutput(this, outputEncoding, output, true);
    }

    setAutoPadding(autoPadding?: unknown): this {
        if (!cipherSetAutoPadding(handleOf(this), !!autoPadding)) {
            throw invalidState('setAutoPadding');
        }

        return this;
    }

    setAAD(aadbuf: unknown, options?: unknown): this {
        const encoding = getStringOption(options, 'encoding');
        getUIntOption(options, 'plaintextLength');
        const data = getArrayBufferOrView(aadbuf, 'aadbuf', encoding);

        if (!cipherSetAad(handleOf(this), data)) {
            throw invalidState('setAAD');
        }

        return this;
    }
}

function writeOutput(
    instance: object,
    outputEncoding: unknown,
    output: Uint8Array,
    end: boolean,
): Uint8Array | string {
    if (outputEncoding && outputEncoding !== 'buffer') {
        const decoder = getDecoder(WeakMapPrototypeGet(decoders, instance), outputEncoding);

        WeakMapPrototypeSet(decoders, instance, decoder);

        return end ? decoder.end(output) : decoder.write(output);
    }

    return fromBytes(output);
}

export class Cipheriv extends CipherBase {
    constructor(cipher: unknown, key: unknown, iv: unknown, options?: unknown) {
        super(createCipherWithIV(cipher, key, iv, options, true));
    }

    getAuthTag(): Uint8Array {
        return fromBytes(cipherGetAuthTag(handleOf(this)));
    }
}

export class Decipheriv extends CipherBase {
    constructor(cipher: unknown, key: unknown, iv: unknown, options?: unknown) {
        super(createCipherWithIV(cipher, key, iv, options, false));
    }

    setAuthTag(tagbuf: unknown, encoding?: unknown): this {
        const name = typeof encoding === 'string' ? encoding : undefined;
        const tag = getArrayBufferOrView(tagbuf, 'buffer', name);

        if (!cipherSetAuthTag(handleOf(this), tag)) {
            throw invalidState('setAuthTag');
        }

        return this;
    }
}

export function createCipheriv(
    cipher: unknown,
    key: unknown,
    iv: unknown,
    options?: unknown,
): Cipheriv {
    return new Cipheriv(cipher, key, iv, options);
}

export function createDecipheriv(
    cipher: unknown,
    key: unknown,
    iv: unknown,
    options?: unknown,
): Decipheriv {
    return new Decipheriv(cipher, key, iv, options);
}

export function getCiphers(): string[] {
    const names: string[] = [];

    for (let index = 0; index < cipherNames.length; index++) {
        names[index] = cipherNames[index];
    }

    return names;
}

export function getCipherInfo(nameOrNid: unknown, options?: unknown): CipherInfo | undefined {
    if (typeof nameOrNid !== 'string' && typeof nameOrNid !== 'number') {
        throw invalidArgType('nameOrNid', ['string', 'number'], nameOrNid);
    }

    if (typeof nameOrNid === 'number') {
        validateInt32(nameOrNid, 'nameOrNid');
    }

    let keyLength: number | undefined;
    let ivLength: number | undefined;

    if (options !== undefined) {
        validateObject(options, 'options');

        if (options['keyLength'] !== undefined) {
            validateInt32(options['keyLength'], 'options.keyLength');
            keyLength = options['keyLength'] + 0;
        }

        if (options['ivLength'] !== undefined) {
            validateInt32(options['ivLength'], 'options.ivLength');
            ivLength = options['ivLength'] + 0;
        }
    }

    let info: CipherInfo | undefined;

    if (typeof nameOrNid === 'string') {
        const lower = StringPrototypeToLowerCase(nameOrNid);
        const alias = cipherAliases[lower];
        const name = alias === undefined ? lower : alias;

        info = cipherTable[name];
    } else {
        for (let index = 0; index < cipherNames.length; index++) {
            const candidate = cipherTable[cipherNames[index]];

            if (candidate !== undefined && candidate.nid === nameOrNid) {
                info = candidate;
                break;
            }
        }
    }

    if (info === undefined) {
        return undefined;
    }

    if (keyLength !== undefined && keyLength !== info.keyLength) {
        return undefined;
    }

    let resultIvLength = info.ivLength;

    if (ivLength !== undefined) {
        if (info.mode === 'gcm') {
            resultIvLength = ivLength === 0 ? undefined : ivLength;
        } else if (ivLength !== (info.ivLength ?? 0)) {
            return undefined;
        }
    }

    const result: Record<string, unknown> = {
        __proto__: null,
        mode: info.mode,
        name: info.name,
        nid: info.nid,
    };

    if (info.blockSize !== undefined) {
        result.blockSize = info.blockSize;
    }

    if (resultIvLength !== undefined) {
        result.ivLength = resultIvLength;
    }

    result.keyLength = info.keyLength;

    return result as unknown as CipherInfo;
}
