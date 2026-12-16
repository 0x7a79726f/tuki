// Web Crypto algorithms and argument conversion. `SubtleCrypto` methods in
// `tuki:crypto/interfaces` load this module on their first call. Its top-level code
// runs after user code, so it must only use captured primordials.
import {
    aesGcmDecrypt,
    aesGcmEncrypt,
    digestAsync,
    keyDerivePbkdf2,
    keyDeriveHkdf,
    hmacSign,
    hmacVerify,
    keyByteLength,
    keyExportJwk,
    keyExportRaw,
    keyFromBytes,
    keyFromJwk,
    keyGenerate,
} from 'tuki:crypto/ops';
import type { NativeKey } from 'tuki:crypto/ops';
import { primordials } from 'tuki:core/primordials';
import {
    copyList,
    createKey,
    CryptoKey,
    isCryptoKey,
    isSubtleCrypto,
    keyAlgorithm,
    keyHandle,
    keyIsExtractable,
    keyUsagesOf,
    type KeyAlgorithm,
    type KeyUsage,
} from 'tuki:crypto/interfaces';
import { checkBrand, isObject, requiredArguments } from 'tuki:webidl/interfaces';
import {
    bufferSourceView,
    createDictionaryConverter,
    ENFORCE_RANGE,
    isBufferSource,
    toBoolean,
    toBufferSource,
    type BufferSourceValue,
    toDOMString,
    toEnum,
    toSequence,
    toOctet,
    toUnsignedLong,
    toUnsignedShort,
} from 'tuki:webidl/conversions';

const {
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
    Uint8Array,
    TypedArraySet,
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
    | 'get key length'
    | 'wrapKey'
    | 'unwrapKey';

type DictionaryType =
    | 'Algorithm'
    | 'HmacImportParams'
    | 'HmacKeyGenParams'
    | 'Pbkdf2Params'
    | 'HkdfParams'
    | 'AesKeyGenParams'
    | 'AesDerivedKeyParams'
    | 'AesGcmParams';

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
    generateKey: { __proto__: null, HMAC: 'HmacKeyGenParams', 'AES-GCM': 'AesKeyGenParams' },
    importKey: {
        __proto__: null,
        HMAC: 'HmacImportParams',
        PBKDF2: 'Algorithm',
        HKDF: 'Algorithm',
        'AES-GCM': 'Algorithm',
    },
    encrypt: { __proto__: null, 'AES-GCM': 'AesGcmParams' },
    decrypt: { __proto__: null, 'AES-GCM': 'AesGcmParams' },
    deriveBits: { __proto__: null, PBKDF2: 'Pbkdf2Params', HKDF: 'HkdfParams' },
    'get key length': {
        __proto__: null,
        HMAC: 'HmacKeyGenParams',
        PBKDF2: 'Algorithm',
        HKDF: 'Algorithm',
        'AES-GCM': 'AesDerivedKeyParams',
    },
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
    salt?: BufferSourceValue;
    info?: BufferSourceValue;
    iterations?: number;
    iv?: Uint8Array;
    additionalData?: Uint8Array;
    tagLength?: number;
}

// Web IDL `AlgorithmIdentifier`, which is `(object or DOMString)`.
function toAlgorithmIdentifier(value: unknown, context: string): object | string {
    return isObject(value) ? value : toDOMString(value, context);
}

interface AlgorithmDictionary {
    name: string;
    hash?: object | string;
    length?: number;
    salt?: BufferSourceValue;
    info?: BufferSourceValue;
    iterations?: number;
    iv?: BufferSourceValue;
    additionalData?: BufferSourceValue;
    tagLength?: number;
}

const toAlgorithm = createDictionaryConverter<AlgorithmDictionary>('Algorithm', [
    { key: 'name', converter: toDOMString, required: true },
]);

function toEnforcedUnsignedLong(value: unknown, context: string): number {
    return toUnsignedLong(value, context, ENFORCE_RANGE);
}

function toEnforcedUnsignedShort(value: unknown, context: string): number {
    return toUnsignedShort(value, context, ENFORCE_RANGE);
}

function toEnforcedOctet(value: unknown, context: string): number {
    return toOctet(value, context, ENFORCE_RANGE);
}

// AesKeyGenParams and AesDerivedKeyParams have the same members.
function aesLengthParams(name: DictionaryType) {
    return createDictionaryConverter<AlgorithmDictionary>(
        name,
        [{ key: 'length', converter: toEnforcedUnsignedShort, required: true }],
        toAlgorithm,
    );
}

// HmacImportParams and HmacKeyGenParams have the same members.
function hmacParams(name: DictionaryType) {
    return createDictionaryConverter<AlgorithmDictionary>(
        name,
        [
            { key: 'hash', converter: toAlgorithmIdentifier, required: true },
            { key: 'length', converter: toEnforcedUnsignedLong },
        ],
        toAlgorithm,
    );
}

const dictionaryConverters: Record<
    DictionaryType,
    (value: unknown, context: string) => AlgorithmDictionary
> = {
    __proto__: null,
    Algorithm: toAlgorithm,
    HmacImportParams: hmacParams('HmacImportParams'),
    HmacKeyGenParams: hmacParams('HmacKeyGenParams'),
    Pbkdf2Params: createDictionaryConverter<AlgorithmDictionary>(
        'Pbkdf2Params',
        [
            { key: 'hash', converter: toAlgorithmIdentifier, required: true },
            { key: 'iterations', converter: toEnforcedUnsignedLong, required: true },
            { key: 'salt', converter: toBufferSource, required: true },
        ],
        toAlgorithm,
    ),
    HkdfParams: createDictionaryConverter<AlgorithmDictionary>(
        'HkdfParams',
        [
            { key: 'hash', converter: toAlgorithmIdentifier, required: true },
            { key: 'info', converter: toBufferSource, required: true },
            { key: 'salt', converter: toBufferSource, required: true },
        ],
        toAlgorithm,
    ),
    AesKeyGenParams: aesLengthParams('AesKeyGenParams'),
    AesDerivedKeyParams: aesLengthParams('AesDerivedKeyParams'),
    AesGcmParams: createDictionaryConverter<AlgorithmDictionary>(
        'AesGcmParams',
        [
            { key: 'additionalData', converter: toBufferSource },
            { key: 'iv', converter: toBufferSource, required: true },
            { key: 'tagLength', converter: toEnforcedOctet },
        ],
        toAlgorithm,
    ),
} as never;

// https://w3c.github.io/webcrypto/#algorithm-normalization-normalize-an-algorithm
function normalizeAlgorithm(algorithm: object | string, operation: Operation): NormalizedAlgorithm {
    if (typeof algorithm === 'string') {
        return normalizeAlgorithm({ name: algorithm }, operation);
    }

    const lowerName = asciiLowerCase(toAlgorithm(algorithm, 'algorithm').name);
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
    const dictionary = dictionaryConverters[type](algorithm, 'algorithm');

    if (type === 'Algorithm') {
        return { name };
    }

    return {
        name,
        hash:
            dictionary.hash === undefined
                ? undefined
                : normalizeAlgorithm(dictionary.hash, 'digest').name,
        length: dictionary.length,
        salt: dictionary.salt === undefined ? undefined : snapshot(dictionary.salt),
        info: dictionary.info === undefined ? undefined : snapshot(dictionary.info),
        iterations: dictionary.iterations,
        iv: dictionary.iv === undefined ? undefined : snapshot(dictionary.iv),
        additionalData:
            dictionary.additionalData === undefined
                ? undefined
                : snapshot(dictionary.additionalData),
        tagLength: dictionary.tagLength,
    };
}

function snapshot(source: BufferSourceValue): Uint8Array {
    const view = bufferSourceView(source);
    const copy = new Uint8Array(primordials.TypedArrayByteLength(view));
    TypedArraySet(copy, view);
    return copy;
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

function toDOMStringSequence(value: unknown, context: string): string[] {
    return toSequence(value, toDOMString, context);
}

const toRsaOtherPrimesInfo = createDictionaryConverter('RsaOtherPrimesInfo', [
    { key: 'd', converter: toDOMString },
    { key: 'r', converter: toDOMString },
    { key: 't', converter: toDOMString },
]);

function toRsaOtherPrimesInfoSequence(value: unknown, context: string): unknown[] {
    return toSequence(value, toRsaOtherPrimesInfo, context);
}

// Web IDL `JsonWebKey`. Every member is converted, although HMAC uses only some of them.
const toJsonWebKey = createDictionaryConverter<JsonWebKey>('JsonWebKey', [
    { key: 'alg', converter: toDOMString },
    { key: 'crv', converter: toDOMString },
    { key: 'd', converter: toDOMString },
    { key: 'dp', converter: toDOMString },
    { key: 'dq', converter: toDOMString },
    { key: 'e', converter: toDOMString },
    { key: 'ext', converter: toBoolean },
    { key: 'k', converter: toDOMString },
    { key: 'key_ops', converter: toDOMStringSequence },
    { key: 'kty', converter: toDOMString },
    { key: 'n', converter: toDOMString },
    { key: 'oth', converter: toRsaOtherPrimesInfoSequence },
    { key: 'p', converter: toDOMString },
    { key: 'q', converter: toDOMString },
    { key: 'qi', converter: toDOMString },
    { key: 'use', converter: toDOMString },
    { key: 'x', converter: toDOMString },
    { key: 'y', converter: toDOMString },
]);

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
            alg: jwkAlgorithm(keyAlgorithm(key).hash!),
            ext: keyIsExtractable(key),
            k: keyExportJwk(handle),
            key_ops: copyList(keyUsagesOf(key)),
            kty: 'oct',
        };
    }

    throw domException(`Unable to export an HMAC key in ${format} format`, 'NotSupportedError');
}

function checkAesUsages(usages: readonly KeyUsage[]): void {
    for (let index = 0; index < usages.length; index++) {
        const usage = usages[index];

        if (
            usage !== 'encrypt' &&
            usage !== 'decrypt' &&
            usage !== 'wrapKey' &&
            usage !== 'unwrapKey'
        ) {
            throw domException('Unsupported key usage for an AES key', 'SyntaxError');
        }
    }
}

function isAesKeyLength(length: number): boolean {
    return length === 128 || length === 192 || length === 256;
}

function aesAlgorithm(name: string, length: number): KeyAlgorithm {
    return ObjectFreeze({ __proto__: null, name, length }) as KeyAlgorithm;
}

// The JWK "alg" value for an AES-GCM key, such as "A256GCM".
function aesJwkAlgorithm(length: number): string {
    return `A${length}GCM`;
}

// https://w3c.github.io/webcrypto/#aes-gcm-operations-generate-key
function generateAesKey(
    algorithm: NormalizedAlgorithm,
    extractable: boolean,
    usages: readonly KeyUsage[],
): CryptoKey {
    checkAesUsages(usages);

    const length = algorithm.length!;

    if (!isAesKeyLength(length)) {
        throw domException('AES key length must be 128, 192 or 256 bits', 'OperationError');
    }

    let handle: NativeKey;

    try {
        handle = keyGenerate(length / 8);
    } catch {
        throw domException('AES key generation failed', 'OperationError');
    }

    const key = createKey(
        extractable,
        aesAlgorithm(algorithm.name, length),
        normalizeUsages(usages),
        handle,
    );

    checkEmptyUsages(usages);

    return key;
}

// https://w3c.github.io/webcrypto/#aes-gcm-operations-import-key
function importAesKey(
    format: KeyFormat,
    keyData: Uint8Array | JsonWebKey,
    algorithm: NormalizedAlgorithm,
    extractable: boolean,
    usages: readonly KeyUsage[],
): CryptoKey {
    checkAesUsages(usages);

    let handle: NativeKey;

    if (format === 'raw') {
        if (!isAesKeyLength(primordials.TypedArrayByteLength(keyData as Uint8Array) * 8)) {
            throw domException('AES key data must be 128, 192 or 256 bits', 'DataError');
        }

        handle = keyFromBytes(keyData as Uint8Array);
    } else if (format === 'jwk') {
        handle = importAesJwk(keyData as JsonWebKey, extractable, usages);
    } else {
        throw domException(`Unable to import an AES key in ${format} format`, 'NotSupportedError');
    }

    const key = createKey(
        extractable,
        aesAlgorithm(algorithm.name, keyByteLength(handle) * 8),
        normalizeUsages(usages),
        handle,
    );

    checkEmptyUsages(usages);

    return key;
}

function importAesJwk(
    jwk: JsonWebKey,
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

    const length = keyByteLength(handle) * 8;

    if (!isAesKeyLength(length)) {
        throw domException('AES key data must be 128, 192 or 256 bits', 'DataError');
    }

    if (jwk.alg !== undefined && jwk.alg !== aesJwkAlgorithm(length)) {
        throw domException('The JWK "alg" member does not match the key length', 'DataError');
    }

    if (usages.length !== 0 && jwk.use !== undefined && jwk.use !== 'enc') {
        throw domException('The JWK "use" member must be "enc"', 'DataError');
    }

    if (jwk.key_ops !== undefined) {
        checkKeyOperations(jwk.key_ops, usages);
    }

    if (jwk.ext === false && extractable) {
        throw domException('The JWK is not extractable', 'DataError');
    }

    return handle;
}

// https://w3c.github.io/webcrypto/#aes-gcm-operations-export-key
function exportAesKey(format: KeyFormat, key: CryptoKey): ArrayBuffer | object {
    const handle = keyHandle(key);

    if (format === 'raw') {
        return keyExportRaw(handle);
    }

    if (format === 'jwk') {
        // Web IDL creates dictionary members in lexicographic order.
        return {
            alg: aesJwkAlgorithm(keyAlgorithm(key).length!),
            ext: keyIsExtractable(key),
            k: keyExportJwk(handle),
            key_ops: copyList(keyUsagesOf(key)),
            kty: 'oct',
        };
    }

    throw domException(`Unable to export an AES key in ${format} format`, 'NotSupportedError');
}

// The tag lengths in bits that https://w3c.github.io/webcrypto/#aes-gcm-operations allows.
function aesGcmTagBytes(algorithm: NormalizedAlgorithm): number {
    const tagLength = algorithm.tagLength ?? 128;

    switch (tagLength) {
        case 32:
        case 64:
        case 96:
        case 104:
        case 112:
        case 120:
        case 128:
            return tagLength / 8;
        default:
            throw domException('Invalid AES-GCM tag length', 'OperationError');
    }
}

function aesGcm(
    operation: 'encrypt' | 'decrypt',
    self: unknown,
    count: number,
    algorithm: unknown,
    key: unknown,
    data: unknown,
): Promise<ArrayBuffer> {
    checkSubtle(self);
    requiredArguments(count, 3, context(operation));

    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const cryptoKey = toCryptoKey(key, 'key');
    const source = toBufferSource(data, 'data');
    const normalized = normalizeAlgorithm(identifier, operation);
    // The specification copies the data after normalizing the algorithm, whose getters
    // can modify or transfer the buffer.
    const bytes = snapshot(source);

    checkKeyOperation(normalized, cryptoKey, operation);

    // Node, through OpenSSL, rejects AES-GCM IVs shorter than 96 bits.
    if (primordials.TypedArrayByteLength(normalized.iv!) < 12) {
        throw domException('AES-GCM IVs must be at least 96 bits', 'OperationError');
    }

    const tagBytes = aesGcmTagBytes(normalized);
    const additionalData = normalized.additionalData ?? new Uint8Array(0);
    const run = operation === 'encrypt' ? aesGcmEncrypt : aesGcmDecrypt;

    return settle(run(keyHandle(cryptoKey), normalized.iv!, additionalData, bytes, tagBytes));
}

function encrypt(self: unknown, count: number, algorithm: unknown, key: unknown, data: unknown) {
    return aesGcm('encrypt', self, count, algorithm, key, data);
}

function decrypt(self: unknown, count: number, algorithm: unknown, key: unknown, data: unknown) {
    return aesGcm('decrypt', self, count, algorithm, key, data);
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
    checkBrand(value, isSubtleCrypto, 'SubtleCrypto');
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

    return settle(hmacSign(keyAlgorithm(cryptoKey).hash!, keyHandle(cryptoKey), bytes));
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
        hmacVerify(keyAlgorithm(cryptoKey).hash!, keyHandle(cryptoKey), signatureBytes, dataBytes),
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

    if (normalized.name === 'AES-GCM') {
        return PromiseResolve(generateAesKey(normalized, isExtractable, usages));
    }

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

    if (normalized.name === 'AES-GCM') {
        return PromiseResolve(
            importAesKey(keyFormat, material as never, normalized, isExtractable, usages),
        );
    }

    return PromiseResolve(
        normalized.name === 'HMAC'
            ? importHmacKey(keyFormat, material as never, normalized, isExtractable, usages)
            : importDerivationKey(
                  keyFormat,
                  material as Uint8Array,
                  normalized,
                  isExtractable,
                  usages,
              ),
    );
}

function exportKey(self: unknown, count: number, format: unknown, key: unknown) {
    checkSubtle(self);
    requiredArguments(count, 2, context('exportKey'));

    const keyFormat = toEnum(format, keyFormats, 'KeyFormat', 'format');
    const cryptoKey = toCryptoKey(key, 'key');

    const name = keyAlgorithm(cryptoKey).name;

    if (name !== 'HMAC' && name !== 'AES-GCM') {
        throw domException('The key algorithm does not support export', 'NotSupportedError');
    }

    if (!keyIsExtractable(cryptoKey)) {
        throw domException('The key is not extractable', 'InvalidAccessError');
    }

    if (name === 'AES-GCM') {
        return PromiseResolve(exportAesKey(keyFormat, cryptoKey));
    }

    return PromiseResolve(exportHmacKey(keyFormat, cryptoKey));
}

function importDerivationKey(
    format: KeyFormat,
    material: Uint8Array,
    algorithm: NormalizedAlgorithm,
    extractable: boolean,
    usages: readonly KeyUsage[],
): CryptoKey {
    if (format !== 'raw')
        throw domException('Derivation keys require raw format', 'NotSupportedError');
    if (extractable) throw domException('Derivation keys cannot be extractable', 'SyntaxError');
    for (let i = 0; i < usages.length; i++) {
        if (usages[i] !== 'deriveBits' && usages[i] !== 'deriveKey')
            throw domException('Unsupported derivation key usage', 'SyntaxError');
    }
    checkEmptyUsages(usages);
    return createKey(
        false,
        ObjectFreeze({ name: algorithm.name }) as KeyAlgorithm,
        normalizeUsages(usages),
        keyFromBytes(material),
    );
}

function derive(
    algorithm: NormalizedAlgorithm,
    key: CryptoKey,
    length: number | null,
): Promise<ArrayBuffer> {
    if (length === null || length % 8 !== 0)
        throw domException('Derivation requires a byte-aligned length', 'OperationError');
    const salt = algorithm.salt as Uint8Array;
    const handle = keyHandle(key);
    if (algorithm.name === 'PBKDF2') {
        if (algorithm.iterations === 0)
            throw domException('PBKDF2 iterations must be positive', 'OperationError');
        return settle(
            keyDerivePbkdf2(algorithm.hash!, handle, salt, algorithm.iterations!, length / 8),
        );
    }
    return settle(
        keyDeriveHkdf(algorithm.hash!, handle, salt, algorithm.info as Uint8Array, length / 8),
    );
}

function deriveBits(
    self: unknown,
    count: number,
    algorithm: unknown,
    baseKey: unknown,
    length: unknown,
) {
    checkSubtle(self);
    requiredArguments(count, 2, context('deriveBits'));
    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const key = toCryptoKey(baseKey, 'baseKey');
    const bits = length == null ? null : toEnforcedUnsignedLong(length, 'length');
    const normalized = normalizeAlgorithm(identifier, 'deriveBits');
    checkKeyOperation(normalized, key, 'deriveBits');
    return derive(normalized, key, bits);
}

function deriveKey(
    self: unknown,
    count: number,
    algorithm: unknown,
    baseKey: unknown,
    derivedKeyType: unknown,
    extractable: unknown,
    keyUsages: unknown,
) {
    checkSubtle(self);
    requiredArguments(count, 5, context('deriveKey'));
    const identifier = toAlgorithmIdentifier(algorithm, 'algorithm');
    const key = toCryptoKey(baseKey, 'baseKey');
    const target = toAlgorithmIdentifier(derivedKeyType, 'derivedKeyType');
    const isExtractable = toBoolean(extractable);
    const usages = toKeyUsages(keyUsages, 'keyUsages');
    const normalized = normalizeAlgorithm(identifier, 'deriveBits');
    const imported = normalizeAlgorithm(target, 'importKey');
    const params = normalizeAlgorithm(target, 'get key length');
    checkKeyOperation(normalized, key, 'deriveKey');

    // PBKDF2 and HKDF do not have an inherent key length. Deriving from them
    // to another KDF therefore fails the source algorithm's length validation.
    let length: number | null = null;

    if (params.name === 'HMAC') {
        length = params.length ?? hashBlockSize(params.hash!);

        if (length === 0) {
            throw domException('HMAC key length must not be zero', 'OperationError');
        }
    } else if (params.name === 'AES-GCM') {
        length = params.length!;

        if (!isAesKeyLength(length)) {
            throw domException('AES key length must be 128, 192 or 256 bits', 'OperationError');
        }
    }

    return PromisePrototypeThen(derive(normalized, key, length), (material) => {
        const bytes = new Uint8Array(material);

        if (imported.name === 'AES-GCM') {
            return importAesKey('raw', bytes, imported, isExtractable, usages);
        }

        return imported.name === 'HMAC'
            ? importHmacKey('raw', bytes, imported, isExtractable, usages)
            : importDerivationKey('raw', bytes, imported, isExtractable, usages);
    });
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
const subtleDeriveBits = rejecting(deriveBits);
const subtleDeriveKey = rejecting(deriveKey);
const subtleEncrypt = rejecting(encrypt);
const subtleDecrypt = rejecting(decrypt);

export {
    subtleDecrypt as decrypt,
    subtleEncrypt as encrypt,
    subtleDigest as digest,
    subtleDeriveBits as deriveBits,
    subtleDeriveKey as deriveKey,
    subtleExportKey as exportKey,
    subtleGenerateKey as generateKey,
    subtleImportKey as importKey,
    subtleSign as sign,
    subtleUnsupported as unsupported,
    subtleVerify as verify,
};
