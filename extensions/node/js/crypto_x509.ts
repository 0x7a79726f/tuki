// X.509 certificate wrapper for node:crypto.
import {
    asymmetricKeyFromDer,
    x509Ca,
    x509CheckIp,
    x509CheckIssued,
    x509Fingerprint,
    x509InfoAccess,
    x509Issuer,
    x509KeyUsage,
    x509Parse,
    x509Pem,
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
    x509SubjectCn,
    x509SubjectEmails,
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
    ObjectDefineProperty,
    StringPrototypeEndsWith,
    StringPrototypeIncludes,
    StringPrototypeIndexOf,
    StringPrototypeSlice,
    StringPrototypeSplit,
    StringPrototypeStartsWith,
    StringPrototypeToLowerCase,
    SymbolToStringTag,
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

function wildcardLabel(label: string, pattern: string, multiLabel: boolean): boolean {
    if (pattern === '*') {
        return label.length > 0 && (multiLabel || !StringPrototypeIncludes(label, '.'));
    }

    let labelIndex = 0;
    let patternIndex = 0;

    while (patternIndex < pattern.length) {
        const character = pattern[patternIndex];

        if (character === '*') {
            patternIndex++;

            if (patternIndex === pattern.length) {
                return (
                    labelIndex <= label.length &&
                    (multiLabel ||
                        !StringPrototypeIncludes(StringPrototypeSlice(label, labelIndex), '.'))
                );
            }

            const next = pattern[patternIndex];

            while (labelIndex < label.length) {
                if (multiLabel || label[labelIndex] === next) {
                    const rest = StringPrototypeSlice(label, labelIndex);

                    if (
                        wildcardLabel(rest, StringPrototypeSlice(pattern, patternIndex), multiLabel)
                    ) {
                        return true;
                    }
                }

                if (!multiLabel && label[labelIndex] === '.') {
                    return false;
                }

                labelIndex++;
            }

            return false;
        }

        if (labelIndex >= label.length || label[labelIndex] !== character) {
            return false;
        }

        labelIndex++;
        patternIndex++;
    }

    return labelIndex === label.length;
}

function matchesHost(pattern: string, host: string, flags: X509Flags): boolean {
    const candidate = StringPrototypeToLowerCase(pattern);
    const target = StringPrototypeToLowerCase(host);

    if (candidate === target) {
        return true;
    }

    if (!flags.wildcards || !StringPrototypeIncludes(candidate, '*')) {
        return false;
    }

    if (StringPrototypeStartsWith(candidate, '*.')) {
        const suffix = StringPrototypeSlice(candidate, 1);

        if (!StringPrototypeEndsWith(target, suffix) || target.length <= suffix.length) {
            return false;
        }

        const prefix = StringPrototypeSlice(target, 0, target.length - suffix.length);

        if (prefix.length === 0) {
            return false;
        }

        return flags.multiLabelWildcards || !StringPrototypeIncludes(prefix, '.');
    }

    if (!flags.partialWildcards) {
        return false;
    }

    const candidateLabels = StringPrototypeSplit(candidate, '.');
    const targetLabels = StringPrototypeSplit(target, '.');

    if (candidateLabels.length !== targetLabels.length) {
        return false;
    }

    for (let index = 0; index < candidateLabels.length; index++) {
        if (
            !wildcardLabel(targetLabels[index], candidateLabels[index], flags.multiLabelWildcards)
        ) {
            return false;
        }
    }

    return true;
}

function matchesEmail(pattern: string, email: string, flags: X509Flags): boolean {
    const candidate = StringPrototypeToLowerCase(pattern);
    const target = StringPrototypeToLowerCase(email);

    if (candidate === target) {
        return true;
    }

    if (!StringPrototypeIncludes(candidate, '@') || !StringPrototypeIncludes(target, '@')) {
        return false;
    }

    const candidateAt = StringPrototypeIndexOf(candidate, '@');
    const targetAt = StringPrototypeIndexOf(target, '@');
    const candidateLocal = StringPrototypeSlice(candidate, 0, candidateAt);
    const candidateDomain = StringPrototypeSlice(candidate, candidateAt + 1);

    if (StringPrototypeSlice(target, 0, targetAt) !== candidateLocal) {
        return false;
    }

    return matchesHost(candidateDomain, StringPrototypeSlice(target, targetAt + 1), flags);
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

    get infoAccess(): Record<string, string[]> | undefined {
        const pairs = x509InfoAccess(this.#handle);

        if (pairs === undefined) {
            return undefined;
        }

        const result: Record<string, string[]> = { __proto__: null };

        for (let index = 0; index < pairs.length; index += 2) {
            const key = pairs[index];
            const value = pairs[index + 1];

            if (result[key] === undefined) {
                result[key] = [value];
            } else {
                ArrayPrototypePush(result[key], value);
            }
        }

        return result;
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
        const patterns = x509SanDns(this.#handle);
        const commonName = x509SubjectCn(this.#handle);

        if (flags.subject !== 'never' && (patterns.length === 0 || flags.subject === 'always')) {
            if (commonName !== undefined && matchesHost(commonName, name, flags)) {
                return commonName;
            }
        }

        for (let index = 0; index < patterns.length; index++) {
            if (matchesHost(patterns[index], name, flags)) {
                return patterns[index];
            }
        }

        return undefined;
    }

    checkEmail(email: unknown, options?: unknown): string | undefined {
        validateString(email, 'email');
        const flags = getFlags(options);
        const patterns = x509SanEmails(this.#handle);
        const subjectEmails = x509SubjectEmails(this.#handle);

        for (let index = 0; index < patterns.length; index++) {
            if (matchesEmail(patterns[index], email, flags)) {
                return patterns[index];
            }
        }

        if (flags.subject !== 'never') {
            for (let index = 0; index < subjectEmails.length; index++) {
                if (matchesEmail(subjectEmails[index], email, flags)) {
                    return subjectEmails[index];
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
        const result: Record<string, unknown> = {
            __proto__: null,
            subject: this.subject,
            issuer: this.issuer,
            subjectaltname: this.subjectAltName,
            infoAccess: this.infoAccess,
            ca: this.ca,
            valid_from: this.validFrom,
            valid_to: this.validTo,
            fingerprint: this.fingerprint,
            fingerprint256: this.fingerprint256,
            fingerprint512: this.fingerprint512,
            ext_key_usage: this.keyUsage,
            serialNumber: this.serialNumber,
            raw: this.raw,
        };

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
