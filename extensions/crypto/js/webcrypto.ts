// Web Crypto algorithms and argument conversion. The interface objects in
// `tuki:crypto/interfaces` load this module on their first operation.
import {
    digestAsync,
    hmacSign,
    hmacVerify,
    keyByteLength,
    keyExportJwk,
    keyExportRaw,
    keyFromBytes,
    keyFromJwk,
    keyGenerate,
    randomFill,
} from 'tuki:crypto/ops';
import type { NativeKey } from 'tuki:crypto/ops';
import { primordials } from 'tuki:core/primordials';
import {
    copyList,
    createKey,
    CryptoKey,
    illegalInvocation,
    isCrypto,
    isCryptoKey,
    isSubtleCrypto,
    keyAlgorithm,
    keyHandle,
    keyIsExtractable,
    keyUsagesOf,
    type KeyAlgorithm,
    type KeyUsage,
} from 'tuki:crypto/interfaces';
import {
    bufferSourceView,
    isBufferSource,
    isObject,
    requiredArguments,
    toArrayBufferView,
    toBoolean,
    toBufferSource,
    type BufferSourceValue,
    toDOMString,
    toEnforcedUnsignedLong,
    toEnum,
    toSequence,
} from 'tuki:crypto/webidl';

const {
    Uint8Array,
    TypeError,
    DOMException,
    ArrayPrototypeIncludes,
    MathCeil,
    ObjectFreeze,
    PromiseReject,
    ReflectApply,
    PromiseResolve,
    PromisePrototypeThen,
    StringPrototypeCharCodeAt,
    StringFromCharCode,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayTag,
} = primordials;

type KeyFormat = 'raw' | 'spki' | 'pkcs8' | 'jwk';

const keyUsages: readonly KeyUsage[] = ObjectFreeze([
    'encrypt',
    'decrypt',
    'sign',
    'verify',
    'deriveKey',
    'deriveBits',
    'wrapKey',
    'unwrapKey',
]);

const keyFormats: readonly KeyFormat[] = ObjectFreeze(['raw', 'spki', 'pkcs8', 'jwk']);

const integerArrays: readonly string[] = ObjectFreeze([
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'BigInt64Array',
    'BigUint64Array',
]);

const MAX_RANDOM_BYTES = 65536;

function domException(message: string, name: string): DOMException {
    return new DOMException(message, name);
}

function asciiLowerCase(value: string): string {
    let result = '';

    for (let index = 0; index < value.length; index++) {
        const code = StringPrototypeCharCodeAt(value, index);

        result += StringFromCharCode(code >= 0x41 && code <= 0x5a ? code + 0x20 : code);
    }

    return result;
}

type Operation =
    | 'digest'
    | 'sign'
    | 'verify'
    | 'generateKey'
    | 'importKey'
    | 'encrypt'
    | 'decrypt'
    | 'deriveBits'
    | 'wrapKey'
    | 'unwrapKey';

type DictionaryType = 'Algorithm' | 'HmacImportParams' | 'HmacKeyGenParams';

// Registered algorithms by operation, keyed by recognized name.
const supportedAlgorithms: Record<Operation, Record<string, DictionaryType>> = {
    __proto__: null,
    digest: {
        __proto__: null,
        'SHA-1': 'Algorithm',
        'SHA-256': 'Algorithm',
        'SHA-384': 'Algorithm',
        'SHA-512': 'Algorithm',
    },
    sign: { __proto__: null, HMAC: 'Algorithm' },
    verify: { __proto__: null, HMAC: 'Algorithm' },
    generateKey: { __proto__: null, HMAC: 'HmacKeyGenParams' },
    importKey: { __proto__: null, HMAC: 'HmacImportParams' },
    encrypt: { __proto__: null },
    decrypt: { __proto__: null },
    deriveBits: { __proto__: null },
    wrapKey: { __proto__: null },
    unwrapKey: { __proto__: null },
} as never;

const registeredNames: Record<Operation, string[]> = {
    __proto__: null,
} as never;

for (const operation in supportedAlgorithms) {
    const names = [];

    for (const name in supportedAlgorithms[operation]) {
        names[names.length] = name;
    }

    registeredNames[operation] = names;
}

interface NormalizedAlgorithm {
    name: string;
    hash?: string;
    length?: number;
}

// Web IDL `AlgorithmIdentifier`, which is `(object or DOMString)`.
function toAlgorithmIdentifier(value: unknown, context: string): object | string {
    return isObject(value) ? value : toDOMString(value, context);
}

function readRequired(dictionary: object, member: string, type: string): unknown {
    const value = dictionary[member];

    if (value === undefined) {
        throw new TypeError(`${type}: the required member '${member}' is missing`);
    }

    return value;
}

// https://w3c.github.io/webcrypto/#algorithm-normalization-normalize-an-algorithm
function normalizeAlgorithm(algorithm: object | string, operation: Operation): NormalizedAlgorithm {
    if (typeof algorithm === 'string') {
        return normalizeAlgorithm({ name: algorithm }, operation);
    }

    const initialName = toDOMString(readRequired(algorithm, 'name', 'Algorithm'), 'Algorithm.name');
    const lowerName = asciiLowerCase(initialName);
    const names = registeredNames[operation];
    let name: string | undefined;

    for (let index = 0; index < names.length; index++) {
        if (asciiLowerCase(names[index]) === lowerName) {
            name = names[index];
        }
    }

    if (name === undefined) {
        throw domException('Unrecognized algorithm name', 'NotSupportedError');
    }

    const type = supportedAlgorithms[operation][name];

    // Converting to the desired dictionary reads every member again, inherited
    // members first, then each dictionary's members in lexicographic order.
    toDOMString(readRequired(algorithm, 'name', type), `${type}.name`);

    if (type === 'Algorithm') {
        return { name };
    }

    const hash = toAlgorithmIdentifier(readRequired(algorithm, 'hash', type), `${type}.hash`);
    const lengthValue = algorithm['length'];
    const length =
        lengthValue === undefined
            ? undefined
            : toEnforcedUnsignedLong(lengthValue, `${type}.length`);

    return {
        name,
        hash: normalizeAlgorithm(hash, 'digest').name,
        length,
    };
}

function toKeyUsages(value: unknown, context: string): KeyUsage[] {
    return toSequence(
        value,
        (item, itemContext) => {
            return toEnum(item, keyUsages, 'KeyUsage', itemContext);
        },
        context,
    );
}

// The usage intersection with all recognized usages, in recognized order.
function normalizeUsages(usages: readonly KeyUsage[]): readonly KeyUsage[] {
    const normalized: KeyUsage[] = [];

    for (let index = 0; index < keyUsages.length; index++) {
        if (ArrayPrototypeIncludes(usages, keyUsages[index])) {
            normalized[normalized.length] = keyUsages[index];
        }
    }

    return ObjectFreeze(normalized);
}

function toCryptoKey(value: unknown, context: string): CryptoKey {
    if (!isCryptoKey(value)) {
        throw new TypeError(`${context} is not of type CryptoKey`);
    }

    return value;
}

interface JsonWebKey {
    alg?: string;
    ext?: boolean;
    k?: string;
    key_ops?: string[];
    kty?: string;
    use?: string;
}

// Web IDL `JsonWebKey`. Only the members used by HMAC are converted.
function toJsonWebKey(value: unknown, context: string): JsonWebKey {
    const jwk: JsonWebKey = {};

    if (value === undefined || value === null) {
        return jwk;
    }

    if (!isObject(value)) {
        throw new TypeError(`${context} is not a JsonWebKey`);
    }

    const alg = value['alg'];

    if (alg !== undefined) {
        jwk.alg = toDOMString(alg, `${context}.alg`);
    }

    const ext = value['ext'];

    if (ext !== undefined) {
        jwk.ext = toBoolean(ext);
    }

    const k = value['k'];

    if (k !== undefined) {
        jwk.k = toDOMString(k, `${context}.k`);
    }

    const keyOps = value['key_ops'];

    if (keyOps !== undefined) {
        jwk.key_ops = toSequence(keyOps, toDOMString, `${context}.key_ops`);
    }

    const kty = value['kty'];

    if (kty !== undefined) {
        jwk.kty = toDOMString(kty, `${context}.kty`);
    }

    const use = value['use'];

    if (use !== undefined) {
        jwk.use = toDOMString(use, `${context}.use`);
    }

    return jwk;
}

// The HMAC hash block sizes in bits from NIST SP 800-224, Table 2.
function hashBlockSize(hash: string): number {
    return hash === 'SHA-384' || hash === 'SHA-512' ? 1024 : 512;
}

function jwkAlgorithm(hash: string): string {
    switch (hash) {
        case 'SHA-1':
            return 'HS1';
        case 'SHA-256':
            return 'HS256';
        case 'SHA-384':
            return 'HS384';
        default:
            return 'HS512';
    }
}

function checkHmacUsages(usages: readonly KeyUsage[]): void {
    for (let index = 0; index < usages.length; index++) {
        if (usages[index] !== 'sign' && usages[index] !== 'verify') {
            throw domException('Unsupported key usage for an HMAC key', 'SyntaxError');
        }
    }
}

function hmacAlgorithm(hash: string, length: number): KeyAlgorithm {
    return ObjectFreeze({ __proto__: null, name: 'HMAC', hash, length }) as KeyAlgorithm;
}

function checkEmptyUsages(usages: readonly KeyUsage[]): void {
    if (usages.length === 0) {
        throw domException('Usages cannot be empty for a secret key', 'SyntaxError');
    }
}

// https://w3c.github.io/webcrypto/#hmac-operations-generate-key
function generateHmacKey(
    algorithm: NormalizedAlgorithm,
    extractable: boolean,
    usages: readonly KeyUsage[],
): CryptoKey {
    checkHmacUsages(usages);

    const hash = algorithm.hash as string;
    let length: number;

    if (algorithm.length === undefined) {
        length = hashBlockSize(hash);
    } else if (algorithm.length !== 0) {
        length = algorithm.length;
    } else {
        throw domException('HMAC key length must not be zero', 'OperationError');
    }

    let handle: NativeKey;

    try {
        handle = keyGenerate(MathCeil(length / 8));
    } catch {
        throw domException('HMAC key generation failed', 'OperationError');
    }

    const key = createKey(
        extractable,
        hmacAlgorithm(hash, length),
        normalizeUsages(usages),
        handle,
    );

    checkEmptyUsages(usages);

    return key;
}

// https://w3c.github.io/webcrypto/#hmac-operations-import-key
function importHmacKey(
    format: KeyFormat,
    keyData: Uint8Array | JsonWebKey,
    algorithm: NormalizedAlgorithm,
    extractable: boolean,
    usages: readonly KeyUsage[],
): CryptoKey {
    if (algorithm.length === 0) {
        throw domException('HMAC key length must not be zero', 'DataError');
    }

    checkHmacUsages(usages);

    const hash = algorithm.hash as string;
    let handle: NativeKey;

    if (format === 'raw') {
        handle = keyFromBytes(keyData as Uint8Array);
    } else if (format === 'jwk') {
        handle = importHmacJwk(keyData as JsonWebKey, hash, extractable, usages);
    } else {
        throw domException(`Unable to import an HMAC key in ${format} format`, 'NotSupportedError');
    }

    let length = keyByteLength(handle) * 8;

    if (length === 0) {
        throw domException('HMAC keys must not be empty', 'DataError');
    }

    if (algorithm.length !== undefined) {
        if (algorithm.length > length || algorithm.length <= length - 8) {
            throw domException('Invalid HMAC key length', 'DataError');
        }

        length = algorithm.length;
    }

    const key = createKey(
        extractable,
        hmacAlgorithm(hash, length),
        normalizeUsages(usages),
        handle,
    );

    checkEmptyUsages(usages);

    return key;
}

function importHmacJwk(
    jwk: JsonWebKey,
    hash: string,
    extractable: boolean,
    usages: readonly KeyUsage[],
): NativeKey {
    if (jwk.kty !== 'oct') {
        throw domException('The JWK "kty" member must be "oct"', 'DataError');
    }

    if (jwk.k === undefined) {
        throw domException('The JWK "k" member is required', 'DataError');
    }

    const handle = keyFromJwk(jwk.k);

    if (handle === undefined) {
        throw domException('The JWK "k" member is not valid base64url', 'DataError');
    }

    if (jwk.alg !== undefined && jwk.alg !== jwkAlgorithm(hash)) {
        throw domException('The JWK "alg" member does not match the hash', 'DataError');
    }

    if (usages.length !== 0 && jwk.use !== undefined && jwk.use !== 'sig') {
        throw domException('The JWK "use" member must be "sig"', 'DataError');
    }

    if (jwk.key_ops !== undefined) {
        checkKeyOperations(jwk.key_ops, usages);
    }

    if (jwk.ext === false && extractable) {
        throw domException('The JWK is not extractable', 'DataError');
    }

    return handle;
}

function checkKeyOperations(operations: readonly string[], usages: readonly KeyUsage[]): void {
    // RFC 7517 section 4.3 forbids duplicate key operation values.
    for (let index = 0; index < operations.length; index++) {
        for (let other = index + 1; other < operations.length; other++) {
            if (operations[index] === operations[other]) {
                throw domException('The JWK "key_ops" member has duplicates', 'DataError');
            }
        }
    }

    for (let index = 0; index < usages.length; index++) {
        if (!ArrayPrototypeIncludes(operations, usages[index])) {
            throw domException('The JWK "key_ops" member does not allow the usages', 'DataError');
        }
    }
}

// https://w3c.github.io/webcrypto/#hmac-operations-export-key
function exportHmacKey(format: KeyFormat, key: CryptoKey): ArrayBuffer | object {
    const handle = keyHandle(key);

    if (format === 'raw') {
        return keyExportRaw(handle);
    }

    if (format === 'jwk') {
        // Web IDL creates dictionary members in lexicographic order.
        return {
            alg: jwkAlgorithm(keyAlgorithm(key).hash),
            ext: keyIsExtractable(key),
            k: keyExportJwk(handle),
            key_ops: copyList(keyUsagesOf(key)),
            kty: 'oct',
        };
    }

    throw domException(`Unable to export an HMAC key in ${format} format`, 'NotSupportedError');
}

function operationError(error: unknown): never {
    const message = isObject(error) ? toDOMString(error['message'], 'message') : 'Operation failed';

    throw domException(message, 'OperationError');
}

// Native work settles from the event loop. Failures become OperationError.
function settle<T>(promise: Promise<T>): Promise<T> {
    return PromisePrototypeThen(promise, undefined, operationError);
}

function checkKeyOperation(algorithm: NormalizedAlgorithm, key: CryptoKey, usage: KeyUsage): void {
    if (algorithm.name !== keyAlgorithm(key).name) {
        throw domException('The key algorithm does not match', 'InvalidAccessError');
    }

    if (!ArrayPrototypeIncludes(keyUsagesOf(key), usage)) {
        throw domException(`The key does not support the "${usage}" usage`, 'InvalidAccessError');
    }
}

function context(operation: string): string {
    return `Failed to execute '${operation}' on 'SubtleCrypto'`;
}

function checkSubtle(value: unknown): void {
    if (!isSubtleCrypto(value)) {
        throw illegalInvocation('SubtleCrypto');
    }
}

function digest(self: unknown, count: number, algorithm: unknown, data: unknown) {
    checkSubtle(self);
    requiredArguments(count, 2, context('digest'));

    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const source = toBufferSource(data, 'data');
    const normalized = normalizeAlgorithm(identifier, 'digest');

    return settle(digestAsync(normalized.name, bufferSourceView(source)));
}

function sign(self: unknown, count: number, algorithm: unknown, key: unknown, data: unknown) {
    checkSubtle(self);
    requiredArguments(count, 3, context('sign'));

    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const cryptoKey = toCryptoKey(key, 'key');
    const source = toBufferSource(data, 'data');
    const normalized = normalizeAlgorithm(identifier, 'sign');
    const bytes = bufferSourceView(source);

    checkKeyOperation(normalized, cryptoKey, 'sign');

    return settle(hmacSign(keyAlgorithm(cryptoKey).hash, keyHandle(cryptoKey), bytes));
}

function verify(
    self: unknown,
    count: number,
    algorithm: unknown,
    key: unknown,
    signature: unknown,
    data: unknown,
) {
    checkSubtle(self);
    requiredArguments(count, 4, context('verify'));

    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const cryptoKey = toCryptoKey(key, 'key');
    const signatureSource = toBufferSource(signature, 'signature');
    const dataSource = toBufferSource(data, 'data');
    const normalized = normalizeAlgorithm(identifier, 'verify');
    const signatureBytes = bufferSourceView(signatureSource);
    const dataBytes = bufferSourceView(dataSource);

    checkKeyOperation(normalized, cryptoKey, 'verify');

    return settle(
        hmacVerify(keyAlgorithm(cryptoKey).hash, keyHandle(cryptoKey), signatureBytes, dataBytes),
    );
}

function generateKey(
    self: unknown,
    count: number,
    algorithm: unknown,
    extractable: unknown,
    keyUsages: unknown,
) {
    checkSubtle(self);
    requiredArguments(count, 3, context('generateKey'));

    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const isExtractable = toBoolean(extractable);
    const usages = toKeyUsages(keyUsages, 'keyUsages');
    const normalized = normalizeAlgorithm(identifier, 'generateKey');

    return PromiseResolve(generateHmacKey(normalized, isExtractable, usages));
}

function importKey(
    self: unknown,
    count: number,
    format: unknown,
    keyData: unknown,
    algorithm: unknown,
    extractable: unknown,
    keyUsages: unknown,
) {
    checkSubtle(self);
    requiredArguments(count, 5, context('importKey'));

    const keyFormat = toEnum(format, keyFormats, 'KeyFormat', 'format');
    // `(BufferSource or JsonWebKey)` selects a buffer source for buffer types and the
    // dictionary for other objects, null, and undefined.
    const bufferData = isBufferSource(keyData);
    const data = bufferData ? toBufferSource(keyData, 'keyData') : toJsonWebKey(keyData, 'keyData');
    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const isExtractable = toBoolean(extractable);
    const usages = toKeyUsages(keyUsages, 'keyUsages');
    const normalized = normalizeAlgorithm(identifier, 'importKey');

    if ((keyFormat === 'jwk') === bufferData) {
        const expected = keyFormat === 'jwk' ? 'a JsonWebKey' : 'a BufferSource';

        throw new TypeError(`keyData must be ${expected} for the ${keyFormat} format`);
    }

    const material = bufferData ? bufferSourceView(data as BufferSourceValue) : data;

    return PromiseResolve(
        importHmacKey(keyFormat, material as never, normalized, isExtractable, usages),
    );
}

function exportKey(self: unknown, count: number, format: unknown, key: unknown) {
    checkSubtle(self);
    requiredArguments(count, 2, context('exportKey'));

    const keyFormat = toEnum(format, keyFormats, 'KeyFormat', 'format');
    const cryptoKey = toCryptoKey(key, 'key');

    if (keyAlgorithm(cryptoKey).name !== 'HMAC') {
        throw domException('The key algorithm does not support export', 'NotSupportedError');
    }

    if (!keyIsExtractable(cryptoKey)) {
        throw domException('The key is not extractable', 'InvalidAccessError');
    }

    return PromiseResolve(exportHmacKey(keyFormat, cryptoKey));
}

// Operations without a registered algorithm still validate their arguments, then
// reject with NotSupportedError from algorithm normalization.
function unsupportedOperation(
    self: unknown,
    count: number,
    method: string,
    operation: Operation,
    required: number,
    algorithm: unknown,
): never {
    checkSubtle(self);
    requiredArguments(count, required, context(method));
    normalizeAlgorithm(toAlgorithmIdentifier(algorithm, 'algorithm'), operation);

    throw domException('Unrecognized algorithm name', 'NotSupportedError');
}

// SubtleCrypto methods return rejected promises instead of throwing.
function rejecting<Arguments extends unknown[], Result>(
    operation: (...args: Arguments) => Promise<Result>,
): (...args: Arguments) => Promise<Result> {
    return (...args) => {
        try {
            return ReflectApply(operation, undefined, args);
        } catch (error) {
            return PromiseReject(error);
        }
    };
}

const subtleDigest = rejecting(digest);
const subtleSign = rejecting(sign);
const subtleVerify = rejecting(verify);
const subtleGenerateKey = rejecting(generateKey);
const subtleImportKey = rejecting(importKey);
const subtleExportKey = rejecting(exportKey);
const subtleUnsupported = rejecting(unsupportedOperation);

export {
    subtleDigest as digest,
    subtleExportKey as exportKey,
    subtleGenerateKey as generateKey,
    subtleImportKey as importKey,
    subtleSign as sign,
    subtleUnsupported as unsupported,
    subtleVerify as verify,
};

function checkCrypto(value: unknown): void {
    if (!isCrypto(value)) {
        throw illegalInvocation('Crypto');
    }
}

export function getRandomValues<T extends ArrayBufferView>(
    self: unknown,
    count: number,
    array: T,
): T {
    checkCrypto(self);
    requiredArguments(count, 1, "Failed to execute 'getRandomValues' on 'Crypto'");
    toArrayBufferView(array, 'array');

    const tag = TypedArrayTag(array);

    if (tag === undefined || !ArrayPrototypeIncludes(integerArrays, tag)) {
        throw domException(
            'The data argument must be an integer-type TypedArray',
            'TypeMismatchError',
        );
    }

    const byteLength = TypedArrayByteLength(array);

    if (byteLength > MAX_RANDOM_BYTES) {
        throw domException('The requested length exceeds 65,536 bytes', 'QuotaExceededError');
    }

    if (byteLength !== 0) {
        const bytes =
            tag === 'Uint8Array'
                ? (array as unknown as Uint8Array)
                : new Uint8Array(TypedArrayBuffer(array), TypedArrayByteOffset(array), byteLength);

        randomFill(bytes);
    }

    return array;
}
