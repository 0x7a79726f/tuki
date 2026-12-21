import {
    createHash as createNativeHash,
    createHmac as createNativeHmac,
    digestCopy,
    digestFinal,
    digestLength,
    digestUpdate,
    keyDeriveHkdf,
    keyFromBytes,
    pbkdf2Async,
    pbkdf2Sync as derivePbkdf2,
    primeCheckAsync,
    primeCheckSync,
    primeGenerateAsync,
    primeGenerateSync,
    randomBytes as nativeRandomBytes,
    randomBytesAsync,
    randomFill as fillRandom,
    randomInt as nativeRandomInt,
    randomUuid,
    scryptAsync,
    scryptCheck,
    scryptSync as deriveScrypt,
    timingSafeEqual as nativeTimingSafeEqual,
} from 'tuki:crypto/ops';
import type { NativeDigest } from 'tuki:crypto/ops';
import { crypto as webcrypto, getRandomValues, subtle } from 'tuki:crypto/interfaces';
import {
    Buffer as BufferConstructor,
    bufferFrom,
    bufferToString,
    fromBytes,
} from 'tuki:node/buffer';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    outOfRange,
    validateBoolean,
    validateFunction,
    validateInt32,
    validateInteger,
    validateNumber,
    validateObject,
    validateString,
    validateUint32,
} from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { isKeyObject } from 'tuki:node/util-brands';
import {
    KeyObject,
    constants,
    createCipheriv,
    createDecipheriv,
    createDiffieHellman,
    createECDH,
    createSecretKey,
    diffieHellman,
    generateKey,
    generateKeySync,
    getCiphers,
    getCurves,
    getDiffieHellman,
    privateEncrypt,
    publicDecrypt,
    secretKeyMaterial,
} from 'tuki:node-crypto/keys';
import {
    Sign,
    Verify,
    createPrivateKey,
    createPublicKey,
    createSign,
    createVerify,
    generateKeyPair,
    generateKeyPairSync,
    privateDecrypt,
    publicEncrypt,
    sign,
    verify,
} from 'tuki:node-crypto/asymmetric';
import { byteView, isArrayBuffer, nativeBytes } from 'tuki:encoding/bytes';
import { primordials } from 'tuki:core/primordials';

const {
    BigInt,
    Error,
    RangeError,
    String,
    TypeError,
    Uint8Array,
    ArrayBufferIsView,
    ArrayBufferByteLength,
    BigIntPrototypeToString,
    DateNow,
    MathCeil,
    MathClz32,
    MathFloor,
    MathMin,
    NumberIsNaN,
    NumberIsSafeInteger,
    NumberPrototypeToString,
    ObjectFreeze,
    PromisePrototypeThen,
    ReflectApply,
    StringPrototypePadStart,
    StringPrototypeToLowerCase,
    StringPrototypeToWellFormed,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayLength,
    TypedArraySet,
    TypedArraySubarray,
    TypedArrayTag,
} = primordials;

// Node's crypto functions return Buffer instances, which are Uint8Arrays here.
type Buffer = Uint8Array;

const isEncoding = BufferConstructor.isEncoding;

// Node's crypto jobs accept at most INT32_MAX bytes.
const kMaxPossibleLength = 2147483647;
const RAND_MAX = 0xffff_ffff_ffff;

const BINARY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
const DATA_INPUT = 'of type string or an instance of Buffer, TypedArray, or DataView';
const KEY_INPUT =
    'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, ' +
    'or CryptoKey';

function hashFinalized() {
    return codedError(Error, 'ERR_CRYPTO_HASH_FINALIZED', 'Digest already called');
}

function invalidDigest(name: string) {
    return codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`);
}

// Node passes strings through `Buffer.from(value, encoding)`.
function getArrayBufferOrView(value: unknown, name: string, encoding?: string): Uint8Array {
    if (typeof value === 'string') {
        return bufferFrom(value, encoding === 'buffer' ? 'utf8' : encoding);
    }

    if (!ArrayBufferIsView(value) && !isArrayBuffer(value)) {
        throw invalidArgType(name, BINARY_INPUT, value);
    }

    return nativeBytes(value);
}

function outputBytes(bytes: Uint8Array, encoding: unknown): Buffer | string {
    // Node converts truthy encodings to strings. Unknown encodings return a Buffer.
    const name = encoding ? String(encoding) : undefined;

    if (name === undefined || name === 'buffer' || !isEncoding(name)) {
        return fromBytes(bytes);
    }

    return ReflectApply(bufferToString, fromBytes(bytes), [name]);
}

function isUtf8(encoding: unknown): boolean {
    if (encoding === undefined || encoding === null || encoding === '') {
        return true;
    }

    if (typeof encoding !== 'string' || !isEncoding(encoding)) {
        return true;
    }

    const name = StringPrototypeToLowerCase(encoding);

    return name === 'utf8' || name === 'utf-8';
}

function updateDigest(handle: NativeDigest, data: unknown, encoding: unknown): void {
    if (typeof data === 'string') {
        if (
            typeof encoding === 'string' &&
            StringPrototypeToLowerCase(encoding) === 'hex' &&
            data.length % 2 !== 0
        ) {
            throw invalidArgValue(
                'encoding',
                encoding,
                `is invalid for data of length ${data.length}`,
            );
        }

        // Unknown encodings use UTF-8, as in Node.
        if (isUtf8(encoding)) {
            digestUpdate(handle, StringPrototypeToWellFormed(data));
        } else {
            digestUpdate(handle, bufferFrom(data, encoding));
        }

        return;
    }

    if (!ArrayBufferIsView(data)) {
        throw invalidArgType('data', DATA_INPUT, data);
    }

    digestUpdate(handle, nativeBytes(data));
}

function validateOutputLength(algorithm: string, options: unknown): void {
    if (typeof options !== 'object' || options === null) {
        return;
    }

    const outputLength = options['outputLength'];

    if (outputLength === undefined) {
        return;
    }

    validateUint32(outputLength, 'options.outputLength');

    // The supported digests are not extendable-output functions.
    if (outputLength !== digestLength(algorithm)) {
        throw codedError(
            Error,
            'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH',
            'not XOF or invalid length',
        );
    }
}

let copying: NativeDigest | undefined;

/**
 * Incremental hashing with `update()`, `digest()`, and `copy()`. Node's stream
 * interface is not implemented.
 */
export class Hash {
    #handle: NativeDigest;
    #algorithm: string;
    #finalized = false;

    constructor(algorithm: string, options?: unknown) {
        const copy = copying;

        copying = undefined;

        if (copy !== undefined) {
            this.#handle = copy;
            this.#algorithm = algorithm;

            return;
        }

        validateString(algorithm, 'algorithm');

        if (digestLength(algorithm) === 0) {
            throw new Error('Digest method not supported');
        }

        validateOutputLength(algorithm, options);
        this.#handle = createNativeHash(algorithm);
        this.#algorithm = algorithm;
    }

    copy(options?: unknown): Hash {
        if (this.#finalized) {
            throw hashFinalized();
        }

        validateOutputLength(this.#algorithm, options);
        copying = digestCopy(this.#handle);

        return new Hash(this.#algorithm);
    }

    update(data: unknown, encoding?: string): this {
        if (this.#finalized) {
            throw hashFinalized();
        }

        updateDigest(this.#handle, data, encoding);

        return this;
    }

    digest(encoding?: string): Buffer | string {
        if (this.#finalized) {
            throw hashFinalized();
        }

        this.#finalized = true;

        return outputBytes(digestFinal(this.#handle), encoding);
    }
}

function prepareSecretKey(key: unknown, encoding: string | undefined): Uint8Array {
    const keyObjectBytes = secretKeyMaterial(key);

    if (keyObjectBytes !== undefined) {
        return keyObjectBytes;
    }

    if (typeof key !== 'string' && !ArrayBufferIsView(key) && !isArrayBuffer(key)) {
        throw invalidArgType('key', KEY_INPUT, key);
    }

    return getArrayBufferOrView(key, 'key', encoding);
}

/** Incremental HMAC with `update()` and `digest()`. Node's stream interface is not implemented. */
export class Hmac {
    #handle: NativeDigest;
    #finalized = false;

    constructor(hmac: string, key: unknown, options?: { encoding?: string }) {
        validateString(hmac, 'hmac');

        let encoding: string | undefined;

        if (options) {
            const value = options.encoding;

            if (value !== undefined && value !== null) {
                validateString(value, 'options.encoding');
                encoding = value;
            }
        }

        const keyBytes = prepareSecretKey(key, encoding);

        if (digestLength(hmac) === 0) {
            throw invalidDigest(hmac);
        }

        this.#handle = createNativeHmac(hmac, keyBytes);
    }

    update(data: unknown, encoding?: string): this {
        if (this.#finalized) {
            throw hashFinalized();
        }

        updateDigest(this.#handle, data, encoding);

        return this;
    }

    // A second call returns an empty result instead of throwing, as in Node.
    digest(encoding?: string): Buffer | string {
        if (this.#finalized) {
            return outputBytes(new Uint8Array(0), encoding);
        }

        this.#finalized = true;

        return outputBytes(digestFinal(this.#handle), encoding);
    }
}

export function createHash(algorithm: string, options?: unknown): Hash {
    return new Hash(algorithm, options);
}

export function createHmac(hmac: string, key: unknown, options?: { encoding?: string }): Hmac {
    return new Hmac(hmac, key, options);
}

function digestOptionBytes(value: unknown, name: string): unknown {
    const bytes = getArrayBufferOrView(value, name);

    for (let index = 0; index < TypedArrayByteLength(bytes); index++) {
        if (bytes[index] === 0) {
            const reported = typeof value === 'string' ? fromBytes(bufferFrom(value)) : value;

            throw invalidArgValue(name, reported, 'must not contain NUL bytes');
        }
    }

    return value;
}

function hashOutputEncoding(encoding: unknown): string {
    if (encoding === undefined || encoding === null) {
        return 'hex';
    }

    validateString(encoding, 'outputEncoding');

    const lower = StringPrototypeToLowerCase(encoding);

    if (lower === 'buffer') {
        return 'buffer';
    }

    if (encoding === '') {
        return 'utf8';
    }

    if (!isEncoding(encoding)) {
        throw invalidArgValue('outputEncoding', encoding, 'is invalid');
    }

    return lower;
}

export function hash(algorithm: unknown, input: unknown, options?: unknown): Buffer | string {
    validateString(algorithm, 'algorithm');

    if (typeof input !== 'string' && !ArrayBufferIsView(input)) {
        throw invalidArgType('input', DATA_INPUT, input);
    }

    let outputLength: unknown;
    let outputEncoding: unknown;
    let functionName: unknown;
    let customization: unknown;

    if (typeof options === 'string') {
        outputEncoding = options;
    } else if (options !== undefined) {
        validateObject(options, 'options');
        outputLength = options['outputLength'];
        outputEncoding = options['outputEncoding'];
        functionName = options['functionName'];

        if (functionName !== undefined) {
            functionName = digestOptionBytes(functionName, 'options.functionName');
        }

        customization = options['customization'];

        if (customization !== undefined) {
            customization = digestOptionBytes(customization, 'options.customization');
        }
    }

    const encoding = hashOutputEncoding(outputEncoding);

    if (outputLength !== undefined) {
        validateUint32(outputLength, 'outputLength');
        outputLength += 0;
    }

    if (digestLength(algorithm) === 0) {
        throw new Error(`Digest method ${algorithm} is not supported`);
    }

    if (functionName !== undefined || customization !== undefined) {
        throw new Error('Digest options are not supported');
    }

    if (outputLength !== undefined && outputLength !== digestLength(algorithm)) {
        throw new Error(
            `Output length ${outputLength} is invalid for ${algorithm}, which does not support XOF`,
        );
    }

    const handle = createNativeHash(algorithm);

    if (typeof input === 'string') {
        digestUpdate(handle, StringPrototypeToWellFormed(input));
    } else {
        digestUpdate(handle, nativeBytes(input, true));
    }

    const bytes = digestFinal(handle);

    if (encoding === 'buffer') {
        return fromBytes(bytes);
    }

    return ReflectApply(bufferToString, fromBytes(bytes), [encoding]);
}

const hashNames = ObjectFreeze([
    'RSA-MD5',
    'RSA-SHA1',
    'RSA-SHA1-2',
    'RSA-SHA256',
    'RSA-SHA384',
    'RSA-SHA512',
    'md5',
    'md5WithRSAEncryption',
    'sha-1',
    'sha-256',
    'sha-384',
    'sha-512',
    'sha1',
    'sha1WithRSAEncryption',
    'sha2-256',
    'sha2-384',
    'sha2-512',
    'sha256',
    'sha256WithRSAEncryption',
    'sha384',
    'sha384WithRSAEncryption',
    'sha512',
    'sha512WithRSAEncryption',
    'ssl3-md5',
    'ssl3-sha1',
]);

/** The supported digest names, in the order Node lists them. */
export function getHashes(): string[] {
    const names: string[] = [];

    for (let index = 0; index < hashNames.length; index++) {
        names[index] = hashNames[index];
    }

    return names;
}

function bufferArgument(value: unknown, name: string): Uint8Array {
    if (!ArrayBufferIsView(value) && !isArrayBuffer(value)) {
        throw codedError(
            TypeError,
            'ERR_INVALID_ARG_TYPE',
            `The "${name}" argument must be an instance of ArrayBuffer, Buffer, TypedArray, ` +
                'or DataView.',
        );
    }

    return nativeBytes(value);
}

export function timingSafeEqual(buf1: unknown, buf2: unknown): boolean {
    const left = bufferArgument(buf1, 'buf1');
    const right = bufferArgument(buf2, 'buf2');

    if (TypedArrayByteLength(left) !== TypedArrayByteLength(right)) {
        throw codedError(
            RangeError,
            'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH',
            'Input buffers must have the same byte length',
        );
    }

    return nativeTimingSafeEqual(left, right);
}

function assertOffset(offset: unknown, elementSize: number, length: number): number {
    validateNumber(offset, 'offset');

    const bytes = offset * elementSize;
    const maxLength = MathMin(length, kMaxPossibleLength);

    if (NumberIsNaN(bytes) || bytes > maxLength || bytes < 0) {
        throw outOfRange('offset', `>= 0 && <= ${maxLength}`, bytes);
    }

    return bytes >>> 0;
}

function assertSize(size: unknown, elementSize: number, offset: number, length: number): number {
    validateNumber(size, 'size');

    const bytes = size * elementSize;

    if (NumberIsNaN(bytes) || bytes > kMaxPossibleLength || bytes < 0) {
        throw outOfRange('size', `>= 0 && <= ${kMaxPossibleLength}`, bytes);
    }

    if (bytes + offset > length) {
        throw outOfRange('size + offset', `<= ${length}`, bytes + offset);
    }

    return bytes >>> 0;
}

export function randomBytes(size: unknown, callback?: unknown): Buffer | undefined {
    const length = assertSize(size, 1, 0, Infinity);

    if (callback === undefined) {
        return fromBytes(nativeRandomBytes(length));
    }

    validateFunction(callback, 'callback');

    PromisePrototypeThen(
        randomBytesAsync(length),
        (bytes) => {
            callback(null, fromBytes(bytes));
        },
        (error) => {
            callback(error);
        },
    );
}

interface FillTarget {
    elementSize: number;
    byteLength: number;
    length: number | undefined;
    bytes: Uint8Array;
    shared: boolean;
}

const elementSizes = {
    __proto__: null,
    Int8Array: 1,
    Uint8Array: 1,
    Uint8ClampedArray: 1,
    Int16Array: 2,
    Uint16Array: 2,
    Float16Array: 2,
    Int32Array: 4,
    Uint32Array: 4,
    Float32Array: 4,
    Float64Array: 8,
    BigInt64Array: 8,
    BigUint64Array: 8,
};

// Intrinsic accessors keep native writes inside the buffer even if user code
// overrides `byteLength`, `length`, or `BYTES_PER_ELEMENT`.
function fillTarget(buf: unknown): FillTarget {
    if (!ArrayBufferIsView(buf) && !isArrayBuffer(buf)) {
        throw invalidArgType('buf', 'an instance of ArrayBuffer or ArrayBufferView', buf);
    }

    const bytes = byteView(buf, true);
    const tag = ArrayBufferIsView(buf) ? TypedArrayTag(buf) : undefined;
    let shared = false;

    try {
        ArrayBufferByteLength(TypedArrayBuffer(bytes));
    } catch {
        shared = true;
    }

    return {
        elementSize: tag === undefined ? 1 : elementSizes[tag],
        byteLength: TypedArrayByteLength(bytes),
        length: tag === undefined ? undefined : TypedArrayLength(buf),
        bytes,
        shared,
    };
}

function rangeView(target: FillTarget, offset: number, size: number): Uint8Array {
    const bytes = target.bytes;

    return new Uint8Array(TypedArrayBuffer(bytes), TypedArrayByteOffset(bytes) + offset, size);
}

function fillSync(target: FillTarget, offset: number, size: number): void {
    const view = rangeView(target, offset, size);

    if (!target.shared) {
        fillRandom(view);

        return;
    }

    // Native code never writes shared memory directly.
    TypedArraySet(view, nativeRandomBytes(size));
}

export function randomFillSync<T extends ArrayBufferView | ArrayBuffer>(
    buf: T,
    offset: unknown = 0,
    size?: unknown,
): T {
    const target = fillTarget(buf);
    const start = assertOffset(offset, target.elementSize, target.byteLength);
    const length =
        size === undefined
            ? target.byteLength - start
            : assertSize(size, target.elementSize, start, target.byteLength);

    if (length !== 0) {
        fillSync(target, start, length);
    }

    return buf;
}

export function randomFill(buf: unknown, offset?: unknown, size?: unknown, callback?: unknown) {
    const target = fillTarget(buf);

    if (typeof offset === 'function') {
        callback = offset;
        offset = 0;
        // A typed array length counts elements, which assertSize() converts to bytes.
        size = target.length;
    } else if (typeof size === 'function') {
        callback = size;
        size = (target.length ?? target.byteLength) - (offset as number);
    } else {
        validateFunction(callback, 'callback');
    }

    const done = callback as Function;

    const start = assertOffset(offset, target.elementSize, target.byteLength);
    const length =
        size === undefined
            ? target.byteLength - start
            : assertSize(size, target.elementSize, start, target.byteLength);

    if (length === 0) {
        done(null, buf);

        return;
    }

    PromisePrototypeThen(
        randomBytesAsync(length),
        (bytes) => {
            let error = null;

            try {
                TypedArraySet(rangeView(target, start, length), bytes);
            } catch (caught) {
                error = caught;
            }

            if (error === null) {
                done(null, buf);
            } else {
                done(error);
            }
        },
        (error) => {
            done(error);
        },
    );
}

export function randomInt(min: unknown, max?: unknown, callback?: unknown): number | undefined {
    const minNotSpecified = typeof max === 'undefined' || typeof max === 'function';

    if (minNotSpecified) {
        callback = max;
        max = min;
        min = 0;
    }

    const isSync = typeof callback === 'undefined';

    if (!isSync) {
        validateFunction(callback, 'callback');
    }

    if (!NumberIsSafeInteger(min)) {
        throw invalidArgType('min', 'a safe integer', min);
    }

    if (!NumberIsSafeInteger(max)) {
        throw invalidArgType('max', 'a safe integer', max);
    }

    if ((max as number) <= (min as number)) {
        throw outOfRange('max', `greater than the value of "min" (${min})`, max);
    }

    const range = (max as number) - (min as number);

    if (!(range <= RAND_MAX)) {
        throw outOfRange(`max${minNotSpecified ? '' : ' - min'}`, `<= ${RAND_MAX}`, range);
    }

    const value = nativeRandomInt(range) + (min as number);

    if (isSync) {
        return value;
    }

    queueNextTick(callback as Function, [undefined, value]);
}

export function randomUUID(options?: unknown): string {
    if (options !== undefined) {
        validateObject(options, 'options');
    }

    const disableEntropyCache = options === undefined ? false : options['disableEntropyCache'];

    if (disableEntropyCache !== undefined) {
        validateBoolean(disableEntropyCache, 'options.disableEntropyCache');
    }

    return randomUuid();
}

function formatUuidV7(bytes: Uint8Array): string {
    let result = '';

    for (let index = 0; index < 16; index++) {
        if (index === 4 || index === 6 || index === 8 || index === 10) {
            result += '-';
        }

        result += StringPrototypePadStart(NumberPrototypeToString(bytes[index], 16), 2, '0');
    }

    return result;
}

const UUID_V7_BATCH_SIZE = 128;
let uuidV7Entropy: Uint8Array | undefined;
let uuidV7Offset = UUID_V7_BATCH_SIZE;

function uuidV7RandomBytes(disableEntropyCache: boolean): Uint8Array {
    if (disableEntropyCache) {
        return nativeRandomBytes(16);
    }

    if (uuidV7Entropy === undefined || uuidV7Offset >= UUID_V7_BATCH_SIZE) {
        uuidV7Entropy = nativeRandomBytes(16 * UUID_V7_BATCH_SIZE);
        uuidV7Offset = 0;
    }

    const bytes = TypedArraySubarray(uuidV7Entropy, uuidV7Offset * 16, (uuidV7Offset + 1) * 16);

    uuidV7Offset++;

    return bytes;
}

export function randomUUIDv7(options?: unknown): string {
    if (options !== undefined) {
        validateObject(options, 'options');
    }

    const disableEntropyCache = options === undefined ? false : options['disableEntropyCache'];

    if (disableEntropyCache !== undefined) {
        validateBoolean(disableEntropyCache, 'options.disableEntropyCache');
    }

    const bytes = uuidV7RandomBytes(disableEntropyCache === true);
    const now = MathFloor(DateNow());

    bytes[0] = MathFloor(now / 2 ** 40) % 256;
    bytes[1] = MathFloor(now / 2 ** 32) % 256;
    bytes[2] = MathFloor(now / 2 ** 24) % 256;
    bytes[3] = MathFloor(now / 2 ** 16) % 256;
    bytes[4] = MathFloor(now / 2 ** 8) % 256;
    bytes[5] = now % 256;
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    return formatUuidV7(bytes);
}

interface Pbkdf2Arguments {
    password: Uint8Array;
    salt: Uint8Array;
    iterations: number;
    keylen: number;
    digest: string;
}

function checkPbkdf2(
    password: unknown,
    salt: unknown,
    iterations: unknown,
    keylen: unknown,
    digest: unknown,
): Pbkdf2Arguments {
    validateString(digest, 'digest');

    const passwordBytes = getArrayBufferOrView(password, 'password');
    const saltBytes = getArrayBufferOrView(salt, 'salt');

    validateInt32(iterations, 'iterations', 1);
    validateInt32(keylen, 'keylen', 0);

    return {
        password: passwordBytes,
        salt: saltBytes,
        iterations,
        keylen,
        digest,
    };
}

function checkDigest(digest: string): void {
    if (digestLength(digest) === 0) {
        throw invalidDigest(digest);
    }
}

export function pbkdf2Sync(
    password: unknown,
    salt: unknown,
    iterations: unknown,
    keylen: unknown,
    digest: unknown,
): Buffer {
    const options = checkPbkdf2(password, salt, iterations, keylen, digest);

    checkDigest(options.digest);

    return fromBytes(
        derivePbkdf2(
            options.digest,
            options.password,
            options.salt,
            options.iterations,
            options.keylen,
        ),
    );
}

export function pbkdf2(
    password: unknown,
    salt: unknown,
    iterations: unknown,
    keylen: unknown,
    digest: unknown,
    callback?: unknown,
): void {
    if (typeof digest === 'function') {
        callback = digest;
        digest = undefined;
    }

    const options = checkPbkdf2(password, salt, iterations, keylen, digest);

    validateFunction(callback, 'callback');
    checkDigest(options.digest);

    PromisePrototypeThen(
        pbkdf2Async(
            options.digest,
            options.password,
            options.salt,
            options.iterations,
            options.keylen,
        ),
        (bytes) => {
            callback(null, fromBytes(bytes));
        },
        (error) => {
            callback(error);
        },
    );
}

const scryptDefaults = ObjectFreeze({
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 32 << 20,
});

interface ScryptArguments {
    password: Uint8Array;
    salt: Uint8Array;
    keylen: number;
    params: [number, number, number, number];
}

function incompatibleOptions(first: string, second: string) {
    return codedError(
        TypeError,
        'ERR_INCOMPATIBLE_OPTION_PAIR',
        `Option "${first}" cannot be used in combination with option "${second}"`,
    );
}

function checkScrypt(
    password: unknown,
    salt: unknown,
    keylen: unknown,
    options: unknown,
): ScryptArguments {
    const passwordBytes = getArrayBufferOrView(password, 'password');
    const saltBytes = getArrayBufferOrView(salt, 'salt');

    validateInt32(keylen, 'keylen', 0);

    let { N, r, p, maxmem } = scryptDefaults;

    if (options && options !== scryptDefaults) {
        const hasN = options['N'] !== undefined;

        if (hasN) {
            N = options['N'];
            validateUint32(N, 'N');
        }

        if (options['cost'] !== undefined) {
            if (hasN) {
                throw incompatibleOptions('N', 'cost');
            }

            N = options['cost'];
            validateUint32(N, 'cost');
        }

        const hasR = options['r'] !== undefined;

        if (hasR) {
            r = options['r'];
            validateUint32(r, 'r');
        }

        if (options['blockSize'] !== undefined) {
            if (hasR) {
                throw incompatibleOptions('r', 'blockSize');
            }

            r = options['blockSize'];
            validateUint32(r, 'blockSize');
        }

        const hasP = options['p'] !== undefined;

        if (hasP) {
            p = options['p'];
            validateUint32(p, 'p');
        }

        if (options['parallelization'] !== undefined) {
            if (hasP) {
                throw incompatibleOptions('p', 'parallelization');
            }

            p = options['parallelization'];
            validateUint32(p, 'parallelization');
        }

        if (options['maxmem'] !== undefined) {
            maxmem = options['maxmem'];
            validateInteger(maxmem, 'maxmem', 0);
        }

        N ||= scryptDefaults.N;
        r ||= scryptDefaults.r;
        p ||= scryptDefaults.p;
        maxmem ||= scryptDefaults.maxmem;
    }

    return {
        password: passwordBytes,
        salt: saltBytes,
        keylen: keylen + 0,
        params: [N, r, p, maxmem],
    };
}

function checkScryptParams(params: [number, number, number, number]): void {
    const status = scryptCheck(params);

    if (status === 0) {
        return;
    }

    const message =
        status === 1 ? 'Invalid scrypt params' : 'Invalid scrypt params: memory limit exceeded';

    throw codedError(RangeError, 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS', message);
}

export function scryptSync(
    password: unknown,
    salt: unknown,
    keylen: unknown,
    options: unknown = scryptDefaults,
): Buffer {
    const checked = checkScrypt(password, salt, keylen, options);

    checkScryptParams(checked.params);

    return fromBytes(deriveScrypt(checked.password, checked.salt, checked.params, checked.keylen));
}

export function scrypt(
    password: unknown,
    salt: unknown,
    keylen: unknown,
    options: unknown,
    callback: unknown = scryptDefaults,
): void {
    if (callback === scryptDefaults) {
        callback = options;
        options = scryptDefaults;
    }

    const checked = checkScrypt(password, salt, keylen, options);

    validateFunction(callback, 'callback');
    checkScryptParams(checked.params);

    PromisePrototypeThen(
        scryptAsync(checked.password, checked.salt, checked.params, checked.keylen),
        (bytes) => {
            callback(null, fromBytes(bytes));
        },
        (error) => {
            callback(error);
        },
    );
}

const HKDF_KEY_INPUT = [
    'string',
    'SecretKeyObject',
    'ArrayBuffer',
    'TypedArray',
    'DataView',
    'Buffer',
];
const HKDF_BYTE_INPUT = ['string', 'ArrayBuffer', 'TypedArray', 'DataView', 'Buffer'];

function hkdfByteSource(value: unknown, name: string): Uint8Array {
    if (typeof value === 'string') {
        return bufferFrom(value);
    }

    if (ArrayBufferIsView(value) || isArrayBuffer(value)) {
        return nativeBytes(value, true);
    }

    throw invalidArgType(name, HKDF_BYTE_INPUT, value);
}

function hkdfKeyBytes(key: unknown): Uint8Array {
    if (isKeyObject(key)) {
        const bytes = secretKeyMaterial(key);

        if (bytes === undefined) {
            throw codedError(
                TypeError,
                'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE',
                `Invalid key object type ${(key as KeyObject).type}, expected secret.`,
            );
        }

        return bytes;
    }

    if (typeof key === 'string') {
        return bufferFrom(key);
    }

    if (ArrayBufferIsView(key) || isArrayBuffer(key)) {
        return nativeBytes(key, true);
    }

    throw invalidArgType('ikm', HKDF_KEY_INPUT, key);
}

interface HkdfArguments {
    digest: string;
    key: Uint8Array;
    salt: Uint8Array;
    info: Uint8Array;
    length: number;
}

function checkHkdf(
    digest: unknown,
    key: unknown,
    salt: unknown,
    info: unknown,
    length: unknown,
): HkdfArguments {
    validateString(digest, 'digest');

    const keyBytes = hkdfKeyBytes(key);
    const saltBytes = hkdfByteSource(salt, 'salt');
    const infoBytes = hkdfByteSource(info, 'info');

    validateInteger(length, 'length', 0);

    const keylen = length + 0;
    const infoLength = TypedArrayByteLength(infoBytes);

    if (infoLength > 1024) {
        throw outOfRange('info', 'must not contain more than 1024 bytes', infoLength);
    }

    checkDigest(digest);

    if (keylen > 255 * digestLength(digest)) {
        throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length');
    }

    return {
        digest,
        key: keyBytes,
        salt: saltBytes,
        info: infoBytes,
        length: keylen,
    };
}

function isMd5Digest(digest: string): boolean {
    const name = StringPrototypeToLowerCase(digest);

    return (
        name === 'md5' ||
        name === 'rsa-md5' ||
        name === 'md5withrsaencryption' ||
        name === 'ssl3-md5'
    );
}

function hkdfDerive(options: HkdfArguments): Uint8Array {
    const hashLength = digestLength(options.digest);
    const salt =
        TypedArrayByteLength(options.salt) === 0 ? new Uint8Array(hashLength) : options.salt;
    const extract = createNativeHmac(options.digest, salt);

    digestUpdate(extract, options.key);

    const prk = digestFinal(extract);
    const output = new Uint8Array(options.length);
    const blocks = MathCeil(options.length / hashLength);
    const counter = new Uint8Array(1);
    let previous: Uint8Array = new Uint8Array(0);
    let offset = 0;

    for (let block = 1; block <= blocks; block++) {
        counter[0] = block;

        const expand = createNativeHmac(options.digest, prk);

        digestUpdate(expand, previous);
        digestUpdate(expand, options.info);
        digestUpdate(expand, counter);
        previous = digestFinal(expand);

        const take = MathMin(hashLength, options.length - offset);

        TypedArraySet(
            TypedArraySubarray(output, offset, offset + take),
            TypedArraySubarray(previous, 0, take),
        );
        offset += take;
    }

    return output;
}

export function hkdfSync(
    digest: unknown,
    key: unknown,
    salt: unknown,
    info: unknown,
    length: unknown,
): ArrayBuffer {
    const options = checkHkdf(digest, key, salt, info, length);

    if (options.length === 0) {
        throw new Error('Deriving bits failed');
    }

    return TypedArrayBuffer(hkdfDerive(options));
}

export function hkdf(
    digest: unknown,
    key: unknown,
    salt: unknown,
    info: unknown,
    length: unknown,
    callback: unknown,
): void {
    const options = checkHkdf(digest, key, salt, info, length);

    validateFunction(callback, 'callback');

    const done = callback as Function;

    if (options.length === 0) {
        queueNextTick(done, [new Error('Deriving bits failed')]);

        return;
    }

    // The native HKDF operation rejects MD5, so derive it on the JavaScript thread.
    if (isMd5Digest(options.digest)) {
        queueNextTick(() => {
            let derived: ArrayBuffer;

            try {
                derived = TypedArrayBuffer(hkdfDerive(options));
            } catch (error) {
                done(error);

                return;
            }

            done(null, derived);
        });

        return;
    }

    PromisePrototypeThen(
        keyDeriveHkdf(
            options.digest,
            keyFromBytes(options.key),
            options.salt,
            options.info,
            options.length,
        ),
        (bits) => {
            done(null, bits);
        },
        (error) => {
            done(error);
        },
    );
}

const PRIME_INPUT = 'of type bigint or an instance of ArrayBuffer, TypedArray, Buffer, or DataView';

// Node passes bigints to OpenSSL as minimal big-endian bytes.
function unsignedBigIntBytes(value: bigint, name: string): Uint8Array {
    if (value < 0n) {
        throw outOfRange(name, '>= 0', value);
    }

    const hex = BigIntPrototypeToString(value, 16);
    const padded = StringPrototypePadStart(hex, hex.length + (hex.length % 2), '0');

    return bufferFrom(padded, 'hex');
}

function primeInput(value: unknown, name: string): Uint8Array {
    if (typeof value === 'bigint') {
        return unsignedBigIntBytes(value, name);
    }

    if (!ArrayBufferIsView(value) && !isArrayBuffer(value)) {
        throw invalidArgType(name, PRIME_INPUT, value);
    }

    return nativeBytes(value);
}

function unsignedBigIntFromBytes(buffer: ArrayBuffer): bigint {
    return BigInt(`0x${bufferToHex(new Uint8Array(buffer))}`);
}

function bufferToHex(bytes: Uint8Array): string {
    return ReflectApply(bufferToString, fromBytes(bytes), ['hex']);
}

function firstNonZero(bytes: Uint8Array): number {
    const length = TypedArrayLength(bytes);
    let index = 0;

    while (index < length && bytes[index] === 0) {
        index++;
    }

    return index;
}

// Compares big-endian unsigned integers that may have leading zero bytes.
function compareUnsigned(left: Uint8Array, right: Uint8Array): number {
    const leftStart = firstNonZero(left);
    const rightStart = firstNonZero(right);
    const leftLength = TypedArrayLength(left);
    const lengthDifference = leftLength - leftStart - (TypedArrayLength(right) - rightStart);

    if (lengthDifference !== 0) {
        return lengthDifference;
    }

    for (let offset = 0; leftStart + offset < leftLength; offset++) {
        const difference = left[leftStart + offset] - right[rightStart + offset];

        if (difference !== 0) {
            return difference;
        }
    }

    return 0;
}

function bitLength(bytes: Uint8Array): number {
    const start = firstNonZero(bytes);

    if (start === TypedArrayLength(bytes)) {
        return 0;
    }

    return (TypedArrayLength(bytes) - start - 1) * 8 + (32 - MathClz32(bytes[start]));
}

interface PrimeJob {
    size: number;
    safe: boolean;
    add: Uint8Array | undefined;
    rem: Uint8Array | undefined;
    bigint: boolean;
}

function createPrimeJob(size: number, options: unknown): PrimeJob {
    validateObject(options, 'options');

    const { safe = false, bigint = false } = options as {
        safe?: unknown;
        bigint?: unknown;
    };
    let { add, rem } = options as { add?: unknown; rem?: unknown };

    validateBoolean(safe, 'options.safe');
    validateBoolean(bigint, 'options.bigint');

    if (add !== undefined) {
        add = primeInput(add, 'options.add');
    }

    if (rem !== undefined) {
        rem = primeInput(rem, 'options.rem');
    }

    const addBytes = add as Uint8Array | undefined;
    const remBytes = rem as Uint8Array | undefined;

    // OpenSSL would loop forever or return a fixed value for these, so Node rejects them.
    if (addBytes !== undefined) {
        if (bitLength(addBytes) > size) {
            throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.add');
        }

        if (remBytes !== undefined && compareUnsigned(addBytes, remBytes) <= 0) {
            throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.rem');
        }
    }

    return { size, safe, add: addBytes, rem: remBytes, bigint };
}

function primeResult(job: PrimeJob, prime: ArrayBuffer): ArrayBuffer | bigint {
    return job.bigint ? unsignedBigIntFromBytes(prime) : prime;
}

export function generatePrime(size: unknown, options: unknown, callback?: unknown): void {
    validateInt32(size, 'size', 1);

    if (typeof options === 'function') {
        callback = options;
        options = {};
    }

    validateFunction(callback, 'callback');

    const job = createPrimeJob(size, options);

    PromisePrototypeThen(
        primeGenerateAsync(job.size, job.safe, job.add, job.rem),
        (prime) => {
            callback(undefined, primeResult(job, prime));
        },
        (error) => {
            callback(error);
        },
    );
}

export function generatePrimeSync(size: unknown, options: unknown = {}): ArrayBuffer | bigint {
    validateInt32(size, 'size', 1);

    const job = createPrimeJob(size, options);

    return primeResult(job, primeGenerateSync(job.size, job.safe, job.add, job.rem));
}

function primeChecks(options: unknown): number {
    validateObject(options, 'options');

    const { checks = 0 } = options as { checks?: unknown };

    // OpenSSL takes the round count as a signed int.
    validateInt32(checks, 'options.checks', 0);

    return checks;
}

export function checkPrime(candidate: unknown, options: unknown = {}, callback?: unknown): void {
    const bytes = primeInput(candidate, 'candidate');

    if (typeof options === 'function') {
        callback = options;
        options = {};
    }

    validateFunction(callback, 'callback');

    const checks = primeChecks(options);

    PromisePrototypeThen(
        primeCheckAsync(bytes, checks),
        (result) => {
            callback(undefined, result);
        },
        (error) => {
            callback(error);
        },
    );
}

export function checkPrimeSync(candidate: unknown, options: unknown = {}): boolean {
    const bytes = primeInput(candidate, 'candidate');

    return primeCheckSync(bytes, primeChecks(options));
}

export { webcrypto, subtle, getRandomValues };
export {
    KeyObject,
    Sign,
    Verify,
    constants,
    createCipheriv,
    createDecipheriv,
    createDiffieHellman,
    createECDH,
    createPrivateKey,
    createPublicKey,
    createSecretKey,
    createSign,
    createVerify,
    diffieHellman,
    generateKey,
    generateKeyPair,
    generateKeyPairSync,
    generateKeySync,
    getCiphers,
    getCurves,
    getDiffieHellman,
    privateDecrypt,
    privateEncrypt,
    publicDecrypt,
    publicEncrypt,
    sign,
    verify,
};

export default {
    Hash,
    Hmac,
    KeyObject,
    Sign,
    Verify,
    checkPrime,
    checkPrimeSync,
    constants,
    createCipheriv,
    createDecipheriv,
    createDiffieHellman,
    createECDH,
    createHash,
    createHmac,
    createPrivateKey,
    createPublicKey,
    createSecretKey,
    createSign,
    createVerify,
    diffieHellman,
    generateKey,
    generateKeyPair,
    generateKeyPairSync,
    generateKeySync,
    generatePrime,
    generatePrimeSync,
    getCiphers,
    getCurves,
    getDiffieHellman,
    getHashes,
    getRandomValues,
    hash,
    hkdf,
    hkdfSync,
    pbkdf2,
    pbkdf2Sync,
    privateDecrypt,
    privateEncrypt,
    publicDecrypt,
    publicEncrypt,
    randomBytes,
    randomFill,
    randomFillSync,
    randomInt,
    randomUUID,
    randomUUIDv7,
    scrypt,
    scryptSync,
    sign,
    subtle,
    timingSafeEqual,
    verify,
    webcrypto,
};
