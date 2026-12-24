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

declare module 'tuki:crypto/ops' {
    const cipherBrand: unique symbol;
    const ecdhBrand: unique symbol;
    const x509Brand: unique symbol;

    export interface NativeCipher {
        readonly [cipherBrand]: true;
    }

    export interface NativeEcdh {
        readonly [ecdhBrand]: true;
    }

    export interface NativeX509 {
        readonly [x509Brand]: true;
    }

    export function cipherCreate(
        encrypt: boolean,
        name: string,
        key: Uint8Array,
        iv: Uint8Array | undefined,
        authTagLength: number,
    ): NativeCipher;
    export function cipherUpdate(handle: NativeCipher, data: Uint8Array): Uint8Array;
    export function cipherFinal(handle: NativeCipher): Uint8Array;
    export function cipherSetAutoPadding(handle: NativeCipher, autoPadding: boolean): boolean;
    export function cipherSetAad(handle: NativeCipher, data: Uint8Array): boolean;
    export function cipherSetAuthTag(handle: NativeCipher, tag: Uint8Array): boolean;
    export function cipherGetAuthTag(handle: NativeCipher): Uint8Array;

    export function asymmetricPrivateEncrypt(
        key: NativeAsymmetricKey,
        data: Uint8Array,
        pkcs1: boolean,
    ): Uint8Array;
    export function asymmetricPublicDecrypt(
        key: NativeAsymmetricKey,
        data: Uint8Array,
        pkcs1: boolean,
    ): Uint8Array;
    export function asymmetricDiffieHellman(
        privateKey: NativeAsymmetricKey,
        publicKey: NativeAsymmetricKey,
    ): Uint8Array;

    export function ecdhCreate(curve: string): NativeEcdh;
    export function ecdhGenerateKeys(handle: NativeEcdh): void;
    export function ecdhGetPublicKey(handle: NativeEcdh, format: string): Uint8Array;
    export function ecdhGetPrivateKey(handle: NativeEcdh): Uint8Array;
    export function ecdhSetPrivateKey(handle: NativeEcdh, key: Uint8Array): void;
    export function ecdhSetPublicKey(handle: NativeEcdh, key: Uint8Array): void;
    export function ecdhComputeSecret(handle: NativeEcdh, key: Uint8Array): Uint8Array;
    export function ecdhConvertKey(key: Uint8Array, curve: string, format: string): Uint8Array;

    export function x509Parse(data: Uint8Array): NativeX509;
    export function x509Subject(state: NativeX509): string;
    export function x509Issuer(state: NativeX509): string;
    /** Alternating attribute names and values, in certificate order. */
    export function x509SubjectEntries(state: NativeX509): string[];
    export function x509IssuerEntries(state: NativeX509): string[];
    export function x509SubjectAltName(state: NativeX509): string | undefined;
    export function x509ValidFrom(state: NativeX509): string;
    export function x509ValidTo(state: NativeX509): string;
    export function x509ValidFromMs(state: NativeX509): number;
    export function x509ValidToMs(state: NativeX509): number;
    export function x509SerialNumber(state: NativeX509): string;
    export function x509SignatureAlgorithm(state: NativeX509): string;
    export function x509SignatureAlgorithmOid(state: NativeX509): string;
    export function x509KeyUsage(state: NativeX509): string[] | undefined;
    export function x509InfoAccess(state: NativeX509): string | undefined;
    export function x509Ca(state: NativeX509): boolean;
    export function x509Raw(state: NativeX509): Uint8Array;
    export function x509Spki(state: NativeX509): Uint8Array;
    export function x509Tbs(state: NativeX509): Uint8Array;
    export function x509Signature(state: NativeX509): Uint8Array;
    export function x509Pem(state: NativeX509): string;
    export function x509SubjectCns(state: NativeX509): string[];
    export function x509SanDns(state: NativeX509): string[];
    export function x509SanEmails(state: NativeX509): string[];
    export function x509SubjectEmails(state: NativeX509): string[];
    export function x509Fingerprint(state: NativeX509, algorithm: string): string;
    export function x509CheckIp(state: NativeX509, ip: string): string | undefined;
    export function x509CheckIssued(state: NativeX509, other: NativeX509): boolean;
    export function x509PublicKeyKind(state: NativeX509): string;
    export function x509Modulus(state: NativeX509): string | undefined;
    export function x509Exponent(state: NativeX509): string | undefined;
    export function x509LegacyPubkey(state: NativeX509): Uint8Array;
    export function x509Bits(state: NativeX509): number | undefined;
    export function x509Asn1Curve(state: NativeX509): string | undefined;
    export function x509NistCurve(state: NativeX509): string | undefined;
    export function x509PssHash(state: NativeX509): string | undefined;
    export function x509PssMgfHash(state: NativeX509): string | undefined;
    export function x509PssSaltLength(state: NativeX509): number | undefined;
}

declare module 'tuki:crypto/ops' {
    export function argon2Sync(
        algorithm: string,
        message: Uint8Array,
        nonce: Uint8Array,
        secret: Uint8Array,
        associatedData: Uint8Array,
        parallelism: number,
        tagLength: number,
        memory: number,
        passes: number,
    ): Uint8Array;
    export function argon2Async(
        algorithm: string,
        message: Uint8Array,
        nonce: Uint8Array,
        secret: Uint8Array,
        associatedData: Uint8Array,
        parallelism: number,
        tagLength: number,
        memory: number,
        passes: number,
    ): Promise<Uint8Array>;
}
