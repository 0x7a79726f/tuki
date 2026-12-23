// X.509 certificate wrapper for node:crypto.
import {
    asymmetricKeyFromDer,
    x509Asn1Curve,
    x509Bits,
    x509Ca,
    x509CheckIp,
    x509CheckIssued,
    x509Exponent,
    x509Fingerprint,
    x509InfoAccess,
    x509Issuer,
    x509IssuerEntries,
    x509KeyUsage,
    x509LegacyPubkey,
    x509Modulus,
    x509NistCurve,
    x509Parse,
    x509Pem,
    x509PublicKeyKind,
    x509PssHash,
    x509PssMgfHash,
    x509PssSaltLength,
    x509Raw,
    x509SanDns,
    x509SanEmails,
    x509SerialNumber,
    x509Signature,
    x509SignatureAlgorithm,
    x509SignatureAlgorithmOid,
    x509Spki,
    x509Subject,
    x509SubjectAltName,
    x509SubjectCns,
    x509SubjectEmails,
    x509SubjectEntries,
    x509Tbs,
    x509ValidFrom,
    x509ValidFromMs,
    x509ValidTo,
    x509ValidToMs,
} from 'tuki:crypto/ops';
import type { NativeX509 } from 'tuki:crypto/ops';
import { primordials } from 'tuki:core/primordials';
import { bufferFrom, fromBytes } from 'tuki:node/buffer';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateBoolean,
    validateObject,
    validateString,
} from 'tuki:node/errors';
import { asymmetricKeyObject } from 'tuki:node-crypto/keys';
import {
    createPublicKey as createPublicKeyForCheck,
    verify as verifySignature,
} from 'tuki:node-crypto/asymmetric';
import { isKeyObject } from 'tuki:node/util-brands';
import { nativeBytes } from 'tuki:encoding/bytes';

const {
    ArrayBufferIsView,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    Date: DateCtor,
    JSONParse,
    ObjectDefineProperty,
    StringPrototypeCharCodeAt,
    StringPrototypeIndexOf,
    StringPrototypeSlice,
    StringPrototypeSplit,
    SymbolToStringTag,
    TypeError,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
} = primordials;

const certificates = new WeakMap<object, NativeX509>();

const BUFFER_INPUT = ['string', 'Buffer', 'TypedArray', 'DataView'];

interface X509Flags {
    subject: string;
    wildcards: boolean;
    partialWildcards: boolean;
    multiLabelWildcards: boolean;
    singleLabelSubdomains: boolean;
}

function getFlags(options?: unknown): X509Flags {
    const value = options === undefined ? {} : options;

    validateObject(value, 'options');

    const subject = value['subject'] === undefined ? 'default' : value['subject'];
    const wildcards = value['wildcards'] === undefined ? true : value['wildcards'];
    const partialWildcards =
        value['partialWildcards'] === undefined ? true : value['partialWildcards'];
    const multiLabelWildcards =
        value['multiLabelWildcards'] === undefined ? false : value['multiLabelWildcards'];
    const singleLabelSubdomains =
        value['singleLabelSubdomains'] === undefined ? false : value['singleLabelSubdomains'];

    validateString(subject, 'options.subject');
    validateBoolean(wildcards, 'options.wildcards');
    validateBoolean(partialWildcards, 'options.partialWildcards');
    validateBoolean(multiLabelWildcards, 'options.multiLabelWildcards');
    validateBoolean(singleLabelSubdomains, 'options.singleLabelSubdomains');

    if (subject !== 'default' && subject !== 'always' && subject !== 'never') {
        throw invalidArgValue('options.subject', subject, 'is invalid');
    }

    return {
        subject,
        wildcards,
        partialWildcards,
        multiLabelWildcards,
        singleLabelSubdomains,
    };
}

const LABEL_START = 1;
const LABEL_HYPHEN = 2;
const LABEL_IDNA = 4;

function charCodeAt(value: string, index: number): number {
    return StringPrototypeCharCodeAt(value, index);
}

function isAsciiDigit(code: number): boolean {
    return code >= 48 && code <= 57;
}

function isAsciiUpper(code: number): boolean {
    return code >= 65 && code <= 90;
}

function isAsciiLower(code: number): boolean {
    return code >= 97 && code <= 122;
}

function isAsciiAlphanumeric(code: number): boolean {
    return isAsciiDigit(code) || isAsciiUpper(code) || isAsciiLower(code);
}

function lowerAscii(code: number): number {
    return isAsciiUpper(code) ? code + 32 : code;
}

function equalNocaseRange(
    left: string,
    leftStart: number,
    right: string,
    rightStart: number,
    length: number,
): boolean {
    for (let index = 0; index < length; index++) {
        if (
            lowerAscii(charCodeAt(left, leftStart + index)) !==
            lowerAscii(charCodeAt(right, rightStart + index))
        ) {
            return false;
        }
    }

    return true;
}

function hasCasePrefix(value: string, index: number, prefix: string): boolean {
    if (value.length - index < prefix.length) {
        return false;
    }

    for (let offset = 0; offset < prefix.length; offset++) {
        if (lowerAscii(charCodeAt(value, index + offset)) !== charCodeAt(prefix, offset)) {
            return false;
        }
    }

    return true;
}

function equalNocase(
    pattern: string,
    subject: string,
    flags: X509Flags,
    dotSubdomains: boolean,
): boolean {
    let patternStart = 0;
    let patternLength = pattern.length;

    if (dotSubdomains) {
        while (patternLength > subject.length) {
            const code = charCodeAt(pattern, patternStart);

            if (code === 0 || (flags.singleLabelSubdomains && code === 46)) {
                break;
            }

            patternStart++;
            patternLength--;
        }
    }

    if (patternLength !== subject.length) {
        return false;
    }

    return equalNocaseRange(pattern, patternStart, subject, 0, patternLength);
}

function validStar(pattern: string, flags: X509Flags): number {
    let star = -1;
    let state = LABEL_START;
    let dots = 0;

    for (let index = 0; index < pattern.length; index++) {
        const code = charCodeAt(pattern, index);

        if (code === 42) {
            const atStart = (state & LABEL_START) !== 0;
            const atEnd = index === pattern.length - 1 || charCodeAt(pattern, index + 1) === 46;

            if (star !== -1 || (state & LABEL_IDNA) !== 0 || dots > 0) {
                return -1;
            }

            if (!flags.partialWildcards && (!atStart || !atEnd)) {
                return -1;
            }

            if (!atStart && !atEnd) {
                return -1;
            }

            star = index;
            state &= ~LABEL_START;
        } else if (isAsciiAlphanumeric(code)) {
            if ((state & LABEL_START) !== 0 && hasCasePrefix(pattern, index, 'xn--')) {
                state |= LABEL_IDNA;
            }

            state &= ~(LABEL_HYPHEN | LABEL_START);
        } else if (code === 46) {
            if ((state & (LABEL_HYPHEN | LABEL_START)) !== 0) {
                return -1;
            }

            state = LABEL_START;
            dots++;
        } else if (code === 45) {
            if ((state & LABEL_START) !== 0) {
                return -1;
            }

            state |= LABEL_HYPHEN;
        } else {
            return -1;
        }
    }

    if ((state & (LABEL_START | LABEL_HYPHEN)) !== 0 || dots < 2) {
        return -1;
    }

    return star;
}

function wildcardMatch(prefix: string, suffix: string, subject: string, flags: X509Flags): boolean {
    const prefixLength = prefix.length;
    const suffixLength = suffix.length;

    if (subject.length < prefixLength + suffixLength) {
        return false;
    }

    if (!equalNocaseRange(prefix, 0, subject, 0, prefixLength)) {
        return false;
    }

    const wildcardStart = prefixLength;
    const wildcardEnd = subject.length - suffixLength;

    if (!equalNocaseRange(subject, wildcardEnd, suffix, 0, suffixLength)) {
        return false;
    }

    let allowMulti = false;
    let allowIdna = false;

    if (prefixLength === 0 && suffixLength > 0 && charCodeAt(suffix, 0) === 46) {
        if (wildcardStart === wildcardEnd) {
            return false;
        }

        allowIdna = true;
        allowMulti = flags.multiLabelWildcards;
    }

    if (!allowIdna && hasCasePrefix(subject, 0, 'xn--')) {
        return false;
    }

    if (wildcardEnd === wildcardStart + 1 && charCodeAt(subject, wildcardStart) === 42) {
        return true;
    }

    for (let index = wildcardStart; index < wildcardEnd; index++) {
        const code = charCodeAt(subject, index);

        if (!(isAsciiAlphanumeric(code) || code === 45 || (allowMulti && code === 46))) {
            return false;
        }
    }

    return true;
}

function equalWildcard(pattern: string, subject: string, flags: X509Flags): boolean {
    const dotSubdomains = subject.length > 1 && charCodeAt(subject, 0) === 46;

    if (!flags.wildcards) {
        return equalNocase(pattern, subject, flags, dotSubdomains);
    }

    if (!dotSubdomains) {
        const star = validStar(pattern, flags);

        if (star !== -1) {
            return wildcardMatch(
                StringPrototypeSlice(pattern, 0, star),
                StringPrototypeSlice(pattern, star + 1),
                subject,
                flags,
            );
        }
    }

    return equalNocase(pattern, subject, flags, dotSubdomains);
}

function matchesHost(pattern: string, host: string, flags: X509Flags): boolean {
    return equalWildcard(pattern, host, flags);
}

function matchesEmail(pattern: string, email: string): boolean {
    if (pattern.length !== email.length) {
        return false;
    }

    let separator = pattern.length;

    while (separator > 0) {
        separator--;

        if (charCodeAt(pattern, separator) === 64 || charCodeAt(email, separator) === 64) {
            if (
                !equalNocaseRange(pattern, separator, email, separator, pattern.length - separator)
            ) {
                return false;
            }

            break;
        }
    }

    if (separator === 0) {
        separator = pattern.length;
    }

    for (let index = 0; index < separator; index++) {
        if (charCodeAt(pattern, index) !== charCodeAt(email, index)) {
            return false;
        }
    }

    return true;
}

function invalidName(): Error {
    return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid name');
}

/** OpenSSL strips one trailing NUL from host and email names. */
function validateName(value: string): string {
    let end = value.length;

    if (end > 0 && charCodeAt(value, end - 1) === 0) {
        end--;
    }

    for (let index = 0; index < end; index++) {
        if (charCodeAt(value, index) === 0) {
            throw invalidName();
        }
    }

    return end === value.length ? value : StringPrototypeSlice(value, 0, end);
}

function nameObject(entries: string[]): Record<string, string | string[]> {
    const result: Record<string, string | string[]> = { __proto__: null };

    for (let index = 0; index < entries.length; index += 2) {
        const key = entries[index];
        const value = entries[index + 1];
        const existing = result[key];

        if (existing === undefined) {
            result[key] = value;
        } else if (typeof existing === 'string') {
            result[key] = [existing, value];
        } else {
            ArrayPrototypePush(existing, value);
        }
    }

    return result;
}

function infoAccessObject(text: string): Record<string, string[]> {
    const result: Record<string, string[]> = { __proto__: null };
    const lines = StringPrototypeSplit(text, '\n');

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const colon = StringPrototypeIndexOf(line, ':');

        if (colon < 0) {
            continue;
        }

        const key = StringPrototypeSlice(line, 0, colon);
        let value = StringPrototypeSlice(line, colon + 1);

        if (charCodeAt(value, 0) === 34) {
            value = JSONParse(value);
        }

        const existing = result[key];

        if (existing === undefined) {
            result[key] = [value];
        } else {
            ArrayPrototypePush(existing, value);
        }
    }

    return result;
}

const signatureDigests: Record<string, string | null> = {
    __proto__: null,
    '1.2.840.113549.1.1.4': 'md5',
    '1.2.840.113549.1.1.5': 'sha1',
    '1.2.840.113549.1.1.11': 'sha256',
    '1.2.840.113549.1.1.12': 'sha384',
    '1.2.840.113549.1.1.13': 'sha512',
    '1.2.840.10045.4.1': 'sha1',
    '1.2.840.10045.4.3.1': 'sha224',
    '1.2.840.10045.4.3.2': 'sha256',
    '1.2.840.10045.4.3.3': 'sha384',
    '1.2.840.10045.4.3.4': 'sha512',
    '1.3.101.112': null,
    '1.3.101.113': null,
};

export class X509Certificate {
    #handle: NativeX509;
    #publicKey: object | undefined;
    #raw: Uint8Array | undefined;

    constructor(buffer: unknown) {
        if (typeof buffer !== 'string' && !ArrayBufferIsView(buffer)) {
            throw invalidArgType('buffer', BUFFER_INPUT, buffer);
        }

        const bytes = typeof buffer === 'string' ? bufferFrom(buffer) : nativeBytes(buffer);

        this.#handle = x509Parse(bytes);
        WeakMapPrototypeSet(certificates, this, this.#handle);
    }

    get subject(): string {
        return x509Subject(this.#handle);
    }

    get subjectAltName(): string | undefined {
        return x509SubjectAltName(this.#handle);
    }

    get issuer(): string {
        return x509Issuer(this.#handle);
    }

    get issuerCertificate(): undefined {
        return undefined;
    }

    get infoAccess(): string | undefined {
        return x509InfoAccess(this.#handle);
    }

    get validFrom(): string {
        return x509ValidFrom(this.#handle);
    }

    get validTo(): string {
        return x509ValidTo(this.#handle);
    }

    get validFromDate(): Date {
        return new DateCtor(x509ValidFromMs(this.#handle));
    }

    get validToDate(): Date {
        return new DateCtor(x509ValidToMs(this.#handle));
    }

    get fingerprint(): string {
        return x509Fingerprint(this.#handle, 'sha1');
    }

    get fingerprint256(): string {
        return x509Fingerprint(this.#handle, 'sha256');
    }

    get fingerprint512(): string {
        return x509Fingerprint(this.#handle, 'sha512');
    }

    get keyUsage(): string[] | undefined {
        const usage = x509KeyUsage(this.#handle);

        return usage === undefined ? undefined : ArrayPrototypeSlice(usage);
    }

    get serialNumber(): string {
        return x509SerialNumber(this.#handle);
    }

    get signatureAlgorithm(): string {
        return x509SignatureAlgorithm(this.#handle);
    }

    get signatureAlgorithmOid(): string {
        return x509SignatureAlgorithmOid(this.#handle);
    }

    get raw(): Uint8Array {
        if (this.#raw === undefined) {
            this.#raw = fromBytes(x509Raw(this.#handle));
        }

        return this.#raw;
    }

    get publicKey(): unknown {
        if (this.#publicKey === undefined) {
            this.#publicKey = asymmetricKeyObject(
                asymmetricKeyFromDer(x509Spki(this.#handle), 'spki', false),
            );
        }

        return this.#publicKey;
    }

    toString(): string {
        return x509Pem(this.#handle);
    }

    toJSON(): string {
        return x509Pem(this.#handle);
    }

    get ca(): boolean {
        return x509Ca(this.#handle);
    }

    checkHost(name: unknown, options?: unknown): string | undefined {
        validateString(name, 'name');
        const flags = getFlags(options);
        const host = validateName(name);
        const patterns = x509SanDns(this.#handle);
        const commonNames = x509SubjectCns(this.#handle);

        for (let index = 0; index < patterns.length; index++) {
            if (matchesHost(patterns[index], host, flags)) {
                return patterns[index];
            }
        }

        if (flags.subject !== 'never' && (patterns.length === 0 || flags.subject === 'always')) {
            for (let index = 0; index < commonNames.length; index++) {
                if (matchesHost(commonNames[index], host, flags)) {
                    return commonNames[index];
                }
            }
        }

        return undefined;
    }

    checkEmail(email: unknown, options?: unknown): string | undefined {
        validateString(email, 'email');
        const flags = getFlags(options);
        const candidate = validateName(email);
        const patterns = x509SanEmails(this.#handle);
        const subjectEmails = x509SubjectEmails(this.#handle);

        for (let index = 0; index < patterns.length; index++) {
            if (matchesEmail(patterns[index], candidate)) {
                return email;
            }
        }

        if (flags.subject !== 'never' && (patterns.length === 0 || flags.subject === 'always')) {
            for (let index = 0; index < subjectEmails.length; index++) {
                if (matchesEmail(subjectEmails[index], candidate)) {
                    return email;
                }
            }
        }

        return undefined;
    }

    checkIP(ip: unknown, options?: unknown): string | undefined {
        validateString(ip, 'ip');
        getFlags(options);

        return x509CheckIp(this.#handle, ip);
    }

    checkIssued(otherCert: unknown): boolean {
        if (typeof otherCert !== 'object' || otherCert === null || !(#handle in otherCert)) {
            throw invalidArgType('otherCert', 'X509Certificate', otherCert);
        }

        return x509CheckIssued(this.#handle, (otherCert as X509Certificate).#handle);
    }

    checkPrivateKey(pkey: unknown): boolean {
        if (!isKeyObject(pkey)) {
            throw invalidArgType('pkey', 'KeyObject', pkey);
        }

        if ((pkey as { type: string }).type !== 'private') {
            throw invalidArgValue('pkey', pkey, 'is invalid');
        }

        const publicKey = createPublicKeyForCheck(pkey) as unknown as {
            export(options: object): unknown;
        };
        const der = publicKey.export({ format: 'der', type: 'spki' }) as Uint8Array;
        const spki = x509Spki(this.#handle);

        if (der.length !== spki.length) {
            return false;
        }

        let difference = 0;

        for (let index = 0; index < der.length; index++) {
            difference |= der[index] ^ spki[index];
        }

        return difference === 0;
    }

    verify(pkey: unknown): boolean {
        if (!isKeyObject(pkey)) {
            throw invalidArgType('pkey', 'KeyObject', pkey);
        }

        if ((pkey as { type: string }).type !== 'public') {
            throw invalidArgValue('pkey', pkey, 'is invalid');
        }

        const oid = x509SignatureAlgorithmOid(this.#handle);

        if (oid === '1.2.840.113549.1.1.10') {
            const digest = x509PssHash(this.#handle);
            const mgfHash = x509PssMgfHash(this.#handle);
            const saltLength = x509PssSaltLength(this.#handle);

            if (digest === undefined || mgfHash !== digest || saltLength === undefined) {
                return false;
            }

            try {
                return verifySignature(
                    digest,
                    fromBytes(x509Tbs(this.#handle)),
                    { key: pkey, padding: 6, saltLength },
                    fromBytes(x509Signature(this.#handle)),
                ) as boolean;
            } catch {
                return false;
            }
        }

        const digest = signatureDigests[oid];

        if (digest === undefined) {
            return false;
        }

        try {
            return verifySignature(
                digest,
                fromBytes(x509Tbs(this.#handle)),
                pkey,
                fromBytes(x509Signature(this.#handle)),
            ) as boolean;
        } catch {
            return false;
        }
    }

    toLegacyObject(): Record<string, unknown> {
        const handle = this.#handle;
        const result: Record<string, unknown> = { __proto__: null };

        result.subject = nameObject(x509SubjectEntries(handle));
        result.issuer = nameObject(x509IssuerEntries(handle));

        const subjectAltName = this.subjectAltName;

        if (subjectAltName !== undefined) {
            result.subjectaltname = subjectAltName;
        }

        const infoAccess = this.infoAccess;

        if (infoAccess !== undefined) {
            result.infoAccess = infoAccessObject(infoAccess);
        }

        result.ca = this.ca;

        const kind = x509PublicKeyKind(handle);

        if (kind === 'rsa') {
            result.modulus = x509Modulus(handle);
            result.exponent = x509Exponent(handle);
            result.pubkey = fromBytes(x509LegacyPubkey(handle));
            result.bits = x509Bits(handle);
        } else if (kind === 'ec') {
            result.pubkey = fromBytes(x509LegacyPubkey(handle));
            result.bits = x509Bits(handle);
        }

        result.valid_from = this.validFrom;
        result.valid_to = this.validTo;
        result.fingerprint = this.fingerprint;
        result.fingerprint256 = this.fingerprint256;
        result.fingerprint512 = this.fingerprint512;

        const keyUsage = this.keyUsage;

        if (keyUsage !== undefined) {
            result.ext_key_usage = keyUsage;
        }

        result.serialNumber = this.serialNumber;
        result.raw = this.raw;

        if (kind === 'ec') {
            const asn1Curve = x509Asn1Curve(handle);
            const nistCurve = x509NistCurve(handle);

            if (asn1Curve !== undefined) {
                result.asn1Curve = asn1Curve;
            }

            if (nistCurve !== undefined) {
                result.nistCurve = nistCurve;
            }
        }

        return result;
    }
}

ObjectDefineProperty(X509Certificate.prototype, SymbolToStringTag, {
    value: 'X509Certificate',
    configurable: true,
});

export function isX509Certificate(value: unknown): value is X509Certificate {
    return (
        typeof value === 'object' &&
        value !== null &&
        WeakMapPrototypeGet(certificates, value) !== undefined
    );
}
