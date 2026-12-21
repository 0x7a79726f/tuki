declare module 'tuki:crypto/ops' {
    const digestBrand: unique symbol;
    const keyBrand: unique symbol;

    export interface NativeDigest {
        readonly [digestBrand]: true;
    }

    export interface NativeKey {
        readonly [keyBrand]: true;
    }

    const asymmetricKeyBrand: unique symbol;

    /** An RSA, EC or Ed25519 key owned by a `KeyObject`. */
    export interface NativeAsymmetricKey {
        readonly [asymmetricKeyBrand]: true;
    }

    export function asymmetricKeyFromPem(text: string): NativeAsymmetricKey;
    export function asymmetricKeyFromDer(
        data: Uint8Array,
        encoding: string,
        isPrivate: boolean,
    ): NativeAsymmetricKey;
    /** Members are kty, crv, n, e, d, p, q, x and y, with empty strings when absent. */
    export function asymmetricKeyFromJwk(members: string[]): NativeAsymmetricKey;
    export function asymmetricKeyPublic(key: NativeAsymmetricKey): NativeAsymmetricKey;
    export function asymmetricKeyIsPrivate(key: NativeAsymmetricKey): boolean;
    export function asymmetricKeyType(key: NativeAsymmetricKey): string;
    /** The OpenSSL curve name, or an empty string for keys other than EC keys. */
    export function asymmetricKeyCurve(key: NativeAsymmetricKey): string;
    /** The modulus length in bits, or 0 for keys other than RSA keys. */
    export function asymmetricKeyModulusLength(key: NativeAsymmetricKey): number;
    export function asymmetricKeyPublicExponent(key: NativeAsymmetricKey): Uint8Array;
    export function asymmetricKeyExportDer(key: NativeAsymmetricKey, encoding: string): Uint8Array;
    export function asymmetricKeyExportPem(key: NativeAsymmetricKey, encoding: string): string;
    /** Alternating member names and values. */
    export function asymmetricKeyExportJwk(key: NativeAsymmetricKey): string[];
    export function asymmetricKeyEquals(
        left: NativeAsymmetricKey,
        right: NativeAsymmetricKey,
    ): boolean;
    /** An empty digest selects the key type's default. */
    export function asymmetricSign(
        key: NativeAsymmetricKey,
        digest: string,
        data: Uint8Array,
        pss: boolean,
        saltLength: number,
        p1363: boolean,
    ): Uint8Array;
    export function asymmetricVerify(
        key: NativeAsymmetricKey,
        digest: string,
        data: Uint8Array,
        signature: Uint8Array,
        pss: boolean,
        saltLength: number,
        p1363: boolean,
    ): boolean;
    export function asymmetricEncrypt(
        key: NativeAsymmetricKey,
        data: Uint8Array,
        oaep: boolean,
        oaepDigest: string,
        label: Uint8Array,
    ): Uint8Array;
    export function asymmetricDecrypt(
        key: NativeAsymmetricKey,
        data: Uint8Array,
        oaep: boolean,
        oaepDigest: string,
        label: Uint8Array,
    ): Uint8Array;
    export function asymmetricGenerate(
        type: string,
        modulusLength: number,
        publicExponent: Uint8Array,
        curve: string,
    ): NativeAsymmetricKey;
    export function asymmetricGenerateAsync(
        type: string,
        modulusLength: number,
        publicExponent: Uint8Array,
        curve: string,
    ): Promise<NativeAsymmetricKey>;

    export function randomFill(view: Uint8Array): void;
    export function randomBytes(size: number): Uint8Array;
    export function randomBytesAsync(size: number): Promise<Uint8Array>;
    export function randomInt(range: number): number;
    export function randomUuid(): string;

    /** The output length in bytes, or 0 when the digest is unsupported. */
    export function digestLength(name: string): number;
    export function createHash(name: string): NativeDigest;
    export function createHmac(name: string, key: Uint8Array): NativeDigest;
    export function digestUpdate(state: NativeDigest, data: string | Uint8Array): void;
    export function digestFinal(state: NativeDigest): Uint8Array;
    export function digestCopy(state: NativeDigest): NativeDigest;
    export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean;

    export function pbkdf2Sync(
        digest: string,
        password: Uint8Array,
        salt: Uint8Array,
        iterations: number,
        keylen: number,
    ): Uint8Array;
    export function pbkdf2Async(
        digest: string,
        password: Uint8Array,
        salt: Uint8Array,
        iterations: number,
        keylen: number,
    ): Promise<Uint8Array>;

    /** Returns 0 when valid, 1 for invalid parameters, and 2 for a memory limit. */
    export function scryptCheck(params: [number, number, number, number]): 0 | 1 | 2;
    export function scryptSync(
        password: Uint8Array,
        salt: Uint8Array,
        params: [number, number, number, number],
        keylen: number,
    ): Uint8Array;
    export function scryptAsync(
        password: Uint8Array,
        salt: Uint8Array,
        params: [number, number, number, number],
        keylen: number,
    ): Promise<Uint8Array>;

    export function digestAsync(name: string, data: Uint8Array): Promise<ArrayBuffer>;
    export function keyDerivePbkdf2(
        hash: string,
        key: NativeKey,
        salt: Uint8Array,
        iterations: number,
        length: number,
    ): Promise<ArrayBuffer>;
    export function keyDeriveHkdf(
        hash: string,
        key: NativeKey,
        salt: Uint8Array,
        info: Uint8Array,
        length: number,
    ): Promise<ArrayBuffer>;
    export function keyDeriveHkdfSync(
        hash: string,
        key: NativeKey,
        salt: Uint8Array,
        info: Uint8Array,
        length: number,
    ): ArrayBuffer;
    export function keyRegisterShared(
        records: WeakMap<object, unknown>,
        create: (handle: NativeKey, fields: unknown[]) => object,
    ): void;
    export function keyFromBytes(data: Uint8Array): NativeKey;
    export function keyFromJwk(encoded: string): NativeKey | undefined;
    export function keyGenerate(byteLength: number): NativeKey;
    export function keyByteLength(key: NativeKey): number;
    export function keyExportRaw(key: NativeKey): ArrayBuffer;
    export function keyExportJwk(key: NativeKey): string;
    export function hmacSign(hash: string, key: NativeKey, data: Uint8Array): Promise<ArrayBuffer>;
    export function hmacVerify(
        hash: string,
        key: NativeKey,
        signature: Uint8Array,
        data: Uint8Array,
    ): Promise<boolean>;

    export function aesGcmEncrypt(
        key: NativeKey,
        iv: Uint8Array,
        additionalData: Uint8Array,
        data: Uint8Array,
        tagBytes: number,
    ): Promise<ArrayBuffer>;
    export function aesGcmDecrypt(
        key: NativeKey,
        iv: Uint8Array,
        additionalData: Uint8Array,
        data: Uint8Array,
        tagBytes: number,
    ): Promise<ArrayBuffer>;

    /** Big-endian prime bytes. `add` and `rem` are big-endian unsigned integers. */
    export function primeGenerateSync(
        bits: number,
        safe: boolean,
        add: Uint8Array | undefined,
        rem: Uint8Array | undefined,
    ): ArrayBuffer;
    export function primeGenerateAsync(
        bits: number,
        safe: boolean,
        add: Uint8Array | undefined,
        rem: Uint8Array | undefined,
    ): Promise<ArrayBuffer>;
    /** `checks` of zero uses the default number of Miller-Rabin rounds. */
    export function primeCheckSync(candidate: Uint8Array, checks: number): boolean;
    export function primeCheckAsync(candidate: Uint8Array, checks: number): Promise<boolean>;
}
