// The Web Crypto interface objects. Bootstrap evaluates this module because the
// interface globals are data properties. Algorithms, argument conversion, and
// `getRandomValues` load synchronously on their first call.
import { keyRegisterShared, randomUuid } from 'tuki:crypto/ops';
import type { NativeKey } from 'tuki:crypto/ops';
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import {
    checkBrand,
    checkInternalConstruction,
    constructInternally,
    defineInterface,
    isObject,
} from 'tuki:webidl/interfaces';

type Algorithms = typeof import('tuki:crypto/algorithms');
type Random = typeof import('tuki:crypto/random');

const loadAlgorithms = lazyModule<Algorithms>('tuki:crypto/algorithms');
const loadRandom = lazyModule<Random>('tuki:crypto/random');

// Keeping the namespaces here skips the native getter on every later call.
let algorithmsModule: Algorithms | undefined;
let randomModule: Random | undefined;

function algorithms(): Algorithms {
    algorithmsModule ??= loadAlgorithms();

    return algorithmsModule;
}

function random(): Random {
    randomModule ??= loadRandom();

    return randomModule;
}

const { ReflectApply, WeakMap, WeakMapPrototypeSet } = primordials;

// Each key's native handle and `[extractable, algorithm, usages]` slots.
const keyRecords = new WeakMap<object, [NativeKey, unknown[]]>();

export type KeyUsage =
    | 'encrypt'
    | 'decrypt'
    | 'sign'
    | 'verify'
    | 'deriveKey'
    | 'deriveBits'
    | 'wrapKey'
    | 'unwrapKey';

export interface KeyAlgorithm {
    readonly name: 'HMAC' | 'PBKDF2' | 'HKDF' | 'AES-GCM';
    readonly hash?: string;
    readonly length?: number;
}

export let createKey: (
    extractable: boolean,
    algorithm: KeyAlgorithm,
    usages: readonly KeyUsage[],
    handle: NativeKey,
) => CryptoKey;
export let isCryptoKey: (value: unknown) => value is CryptoKey;
export let keyHandle: (key: CryptoKey) => NativeKey;
export let keyAlgorithm: (key: CryptoKey) => KeyAlgorithm;
export let keyUsagesOf: (key: CryptoKey) => readonly KeyUsage[];
export let keyIsExtractable: (key: CryptoKey) => boolean;
export let isSubtleCrypto: (value: unknown) => boolean;
export let isCrypto: (value: unknown) => boolean;

export function copyList<T>(list: readonly T[]): T[] {
    const copy: T[] = [];

    for (let index = 0; index < list.length; index++) {
        copy[index] = list[index];
    }

    return copy;
}

// The [[algorithm]] slot converted to an object. Web IDL creates dictionary members in
// lexicographic order, with inherited members first.
function algorithmObject(algorithm: KeyAlgorithm): object {
    // AesKeyAlgorithm adds the key length to KeyAlgorithm.
    if (algorithm.name === 'AES-GCM') return { name: algorithm.name, length: algorithm.length };
    if (algorithm.name !== 'HMAC') return { name: algorithm.name };
    return {
        name: algorithm.name,
        hash: { name: algorithm.hash },
        length: algorithm.length,
    };
}

export class CryptoKey {
    #type: 'secret';
    #extractable: boolean;
    #algorithm: KeyAlgorithm;
    #usages: readonly KeyUsage[];
    #handle: NativeKey;
    #algorithmObject: object | undefined;
    #usagesObject: KeyUsage[] | undefined;

    constructor() {
        checkInternalConstruction();
    }

    static {
        createKey = (extractable, algorithm, usages, handle) => {
            const key = constructInternally(CryptoKey);

            key.#type = 'secret';
            key.#extractable = extractable;
            key.#algorithm = algorithm;
            key.#usages = usages;
            key.#handle = handle;
            WeakMapPrototypeSet(keyRecords, key, [handle, [extractable, algorithm, usages]]);

            return key;
        };
        isCryptoKey = (value): value is CryptoKey => isObject(value) && #handle in value;
        keyHandle = (key) => key.#handle;
        keyAlgorithm = (key) => key.#algorithm;
        keyUsagesOf = (key) => key.#usages;
        keyIsExtractable = (key) => key.#extractable;
    }

    get type(): string {
        checkKey(this);

        return this.#type;
    }

    get extractable(): boolean {
        checkKey(this);

        return this.#extractable;
    }

    get algorithm(): object {
        checkKey(this);

        this.#algorithmObject ??= algorithmObject(this.#algorithm);

        return this.#algorithmObject;
    }

    get usages(): KeyUsage[] {
        checkKey(this);

        this.#usagesObject ??= copyList(this.#usages);

        return this.#usagesObject;
    }
}

// Structured serialization copies a key from these records, and the copy shares the
// native key material.
keyRegisterShared(keyRecords, (handle: NativeKey, fields: any[]) =>
    createKey(fields[0], fields[1], fields[2], handle),
);

function checkKey(value: unknown): void {
    checkBrand(value, isCryptoKey, 'CryptoKey');
}

// Each method passes its receiver and argument count so the implementation can perform
// the brand check and Web IDL argument count check in specification order.
export class SubtleCrypto {
    #brand = true;

    constructor() {
        checkInternalConstruction();
    }

    static {
        isSubtleCrypto = (value) => isObject(value) && #brand in value;
    }

    encrypt(algorithm: unknown, key: unknown, data: unknown) {
        return algorithms().encrypt(this, arguments.length, algorithm, key, data);
    }

    decrypt(algorithm: unknown, key: unknown, data: unknown) {
        return algorithms().decrypt(this, arguments.length, algorithm, key, data);
    }

    sign(algorithm: unknown, key: unknown, data: unknown) {
        return algorithms().sign(this, arguments.length, algorithm, key, data);
    }

    verify(algorithm: unknown, key: unknown, signature: unknown, data: unknown) {
        return algorithms().verify(this, arguments.length, algorithm, key, signature, data);
    }

    digest(algorithm: unknown, data: unknown) {
        return algorithms().digest(this, arguments.length, algorithm, data);
    }

    generateKey(algorithm: unknown, extractable: unknown, keyUsages: unknown) {
        return algorithms().generateKey(this, arguments.length, algorithm, extractable, keyUsages);
    }

    deriveKey(
        algorithm: unknown,
        baseKey: unknown,
        derivedKeyType: unknown,
        extractable: unknown,
        keyUsages: unknown,
    ) {
        return algorithms().deriveKey(
            this,
            arguments.length,
            algorithm,
            baseKey,
            derivedKeyType,
            extractable,
            keyUsages,
        );
    }

    deriveBits(algorithm: unknown, baseKey: unknown, length?: unknown) {
        return algorithms().deriveBits(this, arguments.length, algorithm, baseKey, length);
    }

    importKey(
        format: unknown,
        keyData: unknown,
        algorithm: unknown,
        extractable: unknown,
        keyUsages: unknown,
    ) {
        const count = arguments.length;

        return algorithms().importKey(
            this,
            count,
            format,
            keyData,
            algorithm,
            extractable,
            keyUsages,
        );
    }

    exportKey(format: unknown, key: unknown) {
        return algorithms().exportKey(this, arguments.length, format, key);
    }

    wrapKey(_format: unknown, _key: unknown, _wrappingKey: unknown, wrapAlgorithm: unknown) {
        return algorithms().unsupported(
            this,
            arguments.length,
            'wrapKey',
            'wrapKey',
            4,
            wrapAlgorithm,
        );
    }

    unwrapKey(
        _format: unknown,
        _wrappedKey: unknown,
        _unwrappingKey: unknown,
        unwrapAlgorithm: unknown,
        _unwrappedKeyAlgorithm: unknown,
        _extractable: unknown,
        _keyUsages: unknown,
    ) {
        const count = arguments.length;

        return algorithms().unsupported(this, count, 'unwrapKey', 'unwrapKey', 7, unwrapAlgorithm);
    }
}

export const subtle = constructInternally(SubtleCrypto);

function checkCrypto(value: unknown): void {
    checkBrand(value, isCrypto, 'Crypto');
}

export class Crypto {
    #brand = true;

    constructor() {
        checkInternalConstruction();
    }

    static {
        isCrypto = (value) => isObject(value) && #brand in value;
    }

    get subtle(): SubtleCrypto {
        checkCrypto(this);

        return subtle;
    }

    getRandomValues<T extends ArrayBufferView>(array: T): T {
        return random().getRandomValues(this, arguments.length, array);
    }

    randomUUID(): string {
        checkCrypto(this);

        return randomUuid();
    }
}

export const crypto = constructInternally(Crypto);

const cryptoGetRandomValues = Crypto.prototype.getRandomValues;

// `node:crypto` exports `getRandomValues` as a function that uses the shared instance.
export function getRandomValues<T extends ArrayBufferView>(array: T): T {
    return ReflectApply(cryptoGetRandomValues, crypto, [array]);
}

defineInterface(Crypto.prototype, 'Crypto', ['subtle', 'getRandomValues', 'randomUUID']);
defineInterface(SubtleCrypto.prototype, 'SubtleCrypto', [
    'encrypt',
    'decrypt',
    'sign',
    'verify',
    'digest',
    'generateKey',
    'deriveKey',
    'deriveBits',
    'importKey',
    'exportKey',
    'wrapKey',
    'unwrapKey',
]);
defineInterface(CryptoKey.prototype, 'CryptoKey', ['type', 'extractable', 'algorithm', 'usages']);
