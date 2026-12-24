// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import { X509Certificate, createPrivateKey, createPublicKey, verify } from 'node:crypto';
import {
    caCertificatePem,
    clientCertificatePem,
    otherCertificatePem,
    otherPrivateKeyPem,
    patternCertificatePem,
    serverCertificatePem,
    wildcardCertificatePem,
    wildcardPrivateKeyPem,
} from './fixtures/certificates.mjs';
import {
    aiaCertificatePem,
    canonicalNameCaPem,
    hostOrderCertificatePem,
    issuedCertificatePem,
    noKeyCertSignCaPem,
    pssCertificatePem,
    sameSubjectCaOnePem,
    sameSubjectCaTwoPem,
} from './fixtures/x509-extensions.mjs';
import {
    invalidAiaExtensions,
    invalidCaExtensions,
    invalidLeafExtensions,
    invalidServerExtensions,
} from './fixtures/x509-invalid-extensions.mjs';

test('X509Certificate exposes certificate metadata and fingerprints', () => {
    const certificate = new X509Certificate(serverCertificatePem);

    equal(certificate.subject, 'CN=localhost');
    equal(certificate.issuer, 'CN=Tuki TLS Test CA');
    equal(certificate.subjectAltName, 'DNS:localhost, IP Address:127.0.0.1');
    equal(certificate.validFrom, 'Jan  1 00:00:00 2020 GMT');
    equal(certificate.validTo, 'Jan  1 00:00:00 2040 GMT');
    equal(certificate.validFromDate.toISOString(), '2020-01-01T00:00:00.000Z');
    equal(certificate.validToDate.toISOString(), '2040-01-01T00:00:00.000Z');
    equal(certificate.serialNumber, '02');
    equal(certificate.fingerprint, 'C4:01:23:89:9E:08:5F:F2:45:38:12:33:89:7A:B6:36:FE:B1:67:8C');
    equal(
        certificate.fingerprint256,
        '23:8E:74:A3:92:4F:89:D6:78:1E:49:67:3A:72:4C:5F:DF:8E:12:AC:DD:99:00:08:1E:54:53:6B:CC:E6:8E:4F',
    );
    equal(certificate.signatureAlgorithm, 'ecdsa-with-SHA256');
    equal(certificate.signatureAlgorithmOid, '1.2.840.10045.4.3.2');
    equal(JSON.stringify(certificate.keyUsage), '["1.3.6.1.5.5.7.3.1"]');
    equal(certificate.ca, false);
    equal(certificate.toString(), serverCertificatePem);
    equal(certificate.toJSON(), serverCertificatePem);
    equal(new X509Certificate(certificate.raw).subject, 'CN=localhost');

    const ca = new X509Certificate(caCertificatePem);

    equal(ca.ca, true);
    equal(ca.subjectAltName, undefined);
    equal(ca.keyUsage, undefined);
    equal(ca.serialNumber, '01');

    const client = new X509Certificate(clientCertificatePem);

    equal(client.subject, 'CN=client');
    equal(client.subjectAltName, 'DNS:client');
    equal(client.serialNumber, '03');
});

test('X509Certificate host, IP, issuer and key checks', () => {
    const server = new X509Certificate(serverCertificatePem);
    const ca = new X509Certificate(caCertificatePem);
    const client = new X509Certificate(clientCertificatePem);

    equal(server.checkHost('localhost'), 'localhost');
    equal(server.checkHost('LOCALHOST'), 'localhost');
    equal(server.checkHost('foo.localhost'), undefined);
    equal(server.checkHost('127.0.0.1'), undefined);
    equal(server.checkIP('127.0.0.1'), '127.0.0.1');
    equal(server.checkIP('127.0.0.2'), undefined);
    equal(server.checkIP('::1'), undefined);
    equal(server.checkEmail('a@example.com'), undefined);
    assert(server.checkIssued(ca), 'server issued by CA');
    assert(!ca.checkIssued(server), 'CA not issued by server');
    assert(ca.checkIssued(ca), 'self-signed CA');
    assert(
        !client.checkIssued(new X509Certificate(clientCertificatePem)),
        'client not self issued',
    );

    assert(server.verify(ca.publicKey), 'server verifies with CA key');
    assert(!server.verify(server.publicKey), 'server does not verify with own key');
    assert(ca.verify(ca.publicKey), 'CA verifies with itself');
    assert(!ca.verify(server.publicKey), 'CA rejects wrong key');
    equal(verify('sha256', Buffer.from('x'), ca.publicKey, Buffer.from('00')).valueOf(), false);

    const wildcard = new X509Certificate(wildcardCertificatePem);

    equal(wildcard.checkHost('test.example.com'), 'test.example.com');
    equal(wildcard.checkHost('foo.example.com'), '*.example.com');
    equal(wildcard.checkHost('foo.example.com', { wildcards: false }), undefined);
    equal(wildcard.checkHost('bar.foo.example.com'), undefined);
    equal(wildcard.checkHost('foo.example.com', { multiLabelWildcards: true }), '*.example.com');
    equal(wildcard.checkHost('test.example.com', { subject: 'never' }), 'test.example.com');
    equal(wildcard.checkIP('10.0.0.1'), '10.0.0.1');
    equal(wildcard.checkEmail('b@example.com'), 'b@example.com');
    equal(
        wildcard.subject,
        'C=US\nST=California\nL=City\nO=Org\nOU=Unit\nCN=test.example.com\nemailAddress=a@example.com',
    );
    equal(wildcard.serialNumber, '123456');

    const privateKey = createPrivateKey(wildcardPrivateKeyPem);
    const otherKey = createPrivateKey(otherPrivateKeyPem);

    assert(wildcard.checkPrivateKey(privateKey), 'matching private key');
    assert(!wildcard.checkPrivateKey(otherKey), 'wrong private key');
    assert(wildcard.verify(wildcard.publicKey), 'self-signed verifies');
    assert(!wildcard.verify(new X509Certificate(otherCertificatePem).publicKey), 'wrong key');
    assert(
        createPublicKey(wildcardCertificatePem).equals(wildcard.publicKey),
        'public key from certificate',
    );
});

test('X509Certificate matches OpenSSL wildcard patterns and email rules', () => {
    const certificate = new X509Certificate(patternCertificatePem);

    // Invalid wildcard positions are literal names, not wildcards, and fall through to later SANs.
    equal(certificate.checkHost('foo.example.com'), '*.example.com');
    equal(certificate.checkHost('foo.bar.com'), undefined);
    equal(certificate.checkHost('foo.test.com'), undefined);
    equal(certificate.checkHost('fxxo.example.com'), '*.example.com');
    equal(certificate.checkHost('aXbXc.example.com'), '*.example.com');
    equal(certificate.checkHost('foo.barx.example.com'), undefined);
    equal(
        certificate.checkHost('foo.barx.example.com', { multiLabelWildcards: true }),
        '*.example.com',
    );
    equal(certificate.checkHost('a.b.example.com'), undefined);
    equal(certificate.checkHost('a.b.example.com', { multiLabelWildcards: true }), '*.example.com');

    // Partial wildcards are only allowed at the edge of the first label.
    equal(certificate.checkHost('barx.example.com'), 'bar*.example.com');
    equal(certificate.checkHost('barx.example.com', { partialWildcards: false }), '*.example.com');
    equal(certificate.checkHost('xbar.example.com'), '*bar.example.com');
    equal(certificate.checkHost('xbar.example.com', { partialWildcards: false }), '*.example.com');
    equal(certificate.checkHost('fxxo.example.com', { partialWildcards: false }), '*.example.com');

    equal(certificate.checkHost('test.example.com'), '*.example.com');
    equal(certificate.checkHost('test.example.com', { wildcards: false }), 'test.example.com');
    equal(certificate.checkHost('foo.example.com', { wildcards: false }), undefined);
    equal(
        certificate.checkHost('foo.example.com', { singleLabelSubdomains: true }),
        '*.example.com',
    );
    equal(certificate.checkHost('foo.example.com', { subject: 'never' }), '*.example.com');

    // Email local-parts are case-sensitive, domains are case-insensitive, and DNS wildcards do
    // not apply to email addresses.
    equal(certificate.checkEmail('b@example.com'), 'b@example.com');
    equal(certificate.checkEmail('b@EXAMPLE.COM'), 'b@EXAMPLE.COM');
    equal(certificate.checkEmail('B@example.com'), undefined);
    equal(certificate.checkEmail('b@foo.example.com'), undefined);
    equal(certificate.checkEmail('x@a.b.example.com'), undefined);
    equal(certificate.checkEmail('axb@example.org'), undefined);
    equal(certificate.checkEmail('a*b@example.org'), 'a*b@example.org');

    // An email SAN suppresses subject fallback unless subject: 'always' is requested.
    equal(certificate.checkEmail('subject@example.com'), undefined);
    equal(certificate.checkEmail('subject@example.com', { subject: 'never' }), undefined);
    equal(
        certificate.checkEmail('subject@example.com', { subject: 'always' }),
        'subject@example.com',
    );
    equal(
        certificate.checkEmail('subject@EXAMPLE.COM', { subject: 'always' }),
        'subject@EXAMPLE.COM',
    );
    equal(certificate.checkEmail('SUBJECT@example.com', { subject: 'always' }), undefined);
});

test('X509Certificate validates types and certificate encoding', () => {
    throwsLike(() => new X509Certificate(1), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => new X509Certificate(new ArrayBuffer(4)), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => new X509Certificate('not a certificate'), {
        name: 'Error',
        code: 'ERR_OSSL_PEM_NO_START_LINE',
    });

    const certificate = new X509Certificate(serverCertificatePem);

    throwsLike(() => certificate.checkHost(1), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => certificate.checkHost('localhost', { subject: 'sometimes' }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
    throwsLike(() => certificate.checkIssued({}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => certificate.checkPrivateKey({}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => certificate.verify({}), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => certificate.verify(createPrivateKey(otherPrivateKeyPem)), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
    });
});

test('X509Certificate infoAccess is a newline string and legacy groups it', () => {
    const aia = new X509Certificate(aiaCertificatePem);

    equal(
        aia.infoAccess,
        'OCSP - URI:http://ocsp.example.test/\n' +
            'OCSP - URI:http://ocsp2.example.test/\n' +
            'CA Issuers - URI:http://ca.example.test/ca.crt',
    );

    const legacy = aia.toLegacyObject();

    equal(Object.getPrototypeOf(legacy.subject), null);
    equal(Object.getPrototypeOf(legacy.issuer), null);
    equal(
        JSON.stringify(legacy.subject),
        '{"C":"US","O":"Org","OU":["One","Two"],"CN":"aia.example.test"}',
    );
    equal(
        JSON.stringify(legacy.issuer),
        '{"C":"US","O":"Org","OU":["One","Two"],"CN":"aia.example.test"}',
    );
    equal(legacy.subjectaltname, 'DNS:aia.example.test');
    equal(
        JSON.stringify(legacy.infoAccess),
        '{"OCSP - URI":["http://ocsp.example.test/","http://ocsp2.example.test/"],' +
            '"CA Issuers - URI":["http://ca.example.test/ca.crt"]}',
    );
    equal(Object.getPrototypeOf(legacy.infoAccess), null);
    equal(legacy.ca, false);
    equal(legacy.exponent, '0x10001');
    equal(legacy.bits, 1024);
    assert(/^[0-9A-F]+$/.test(legacy.modulus), 'modulus is uppercase hex');
    equal(legacy.modulus.length, 256);
    assert(
        Buffer.from(legacy.pubkey).equals(
            Buffer.from(aia.publicKey.export({ format: 'der', type: 'spki' })),
        ),
        'RSA legacy pubkey is SPKI DER',
    );
    equal('asn1Curve' in legacy, false);
    equal('nistCurve' in legacy, false);
    equal(legacy.valid_from, aia.validFrom);
    equal(legacy.valid_to, aia.validTo);
    equal(legacy.ext_key_usage, undefined);

    const server = new X509Certificate(serverCertificatePem);
    const ecLegacy = server.toLegacyObject();

    equal(ecLegacy.bits, 256);
    equal(ecLegacy.asn1Curve, 'prime256v1');
    equal(ecLegacy.nistCurve, 'P-256');
    equal('modulus' in ecLegacy, false);
    equal('exponent' in ecLegacy, false);
    equal(ecLegacy.pubkey.length, 65);
    equal('infoAccess' in ecLegacy, false);
    equal(JSON.stringify(ecLegacy.ext_key_usage), '["1.3.6.1.5.5.7.3.1"]');
});

test('X509Certificate verifies RSA-PSS certificate signatures', () => {
    const pss = new X509Certificate(pssCertificatePem);

    equal(pss.signatureAlgorithm, 'rsassaPss');
    equal(pss.signatureAlgorithmOid, '1.2.840.113549.1.1.10');
    assert(pss.verify(pss.publicKey), 'PSS self-signature verifies');
    assert(!pss.verify(new X509Certificate(aiaCertificatePem).publicKey), 'wrong PSS key');
});

test('X509Certificate checkIssued matches canonical names, AKID/SKID and key usage', () => {
    const ca1 = new X509Certificate(sameSubjectCaOnePem);
    const ca2 = new X509Certificate(sameSubjectCaTwoPem);
    const noKeyCertSign = new X509Certificate(noKeyCertSignCaPem);
    const canonical = new X509Certificate(canonicalNameCaPem);
    const issued = new X509Certificate(issuedCertificatePem);

    assert(ca1.checkIssued(ca1), 'self-issued CA');
    assert(!ca1.checkIssued(ca2), 'same subject different key AKID/SKID mismatch');
    assert(!ca2.checkIssued(ca1), 'reverse AKID/SKID mismatch');
    assert(issued.checkIssued(ca1), 'issued by matching CA');
    assert(!issued.checkIssued(ca2), 'same-subject CA with different key rejected');
    assert(!issued.checkIssued(noKeyCertSign), 'issuer without keyCertSign rejected');
    assert(issued.checkIssued(canonical), 'canonical X509_NAME comparison accepts case variant');
    assert(ca1.checkIssued(canonical), 'canonical issuer names compare equal');
    assert(!issued.checkIssued(issued), 'leaf cannot issue itself');
});

test('X509Certificate host, IP and email validation matches Node', () => {
    const server = new X509Certificate(serverCertificatePem);
    const wildcard = new X509Certificate(wildcardCertificatePem);

    equal(server.checkHost('localhost\0'), 'localhost');
    equal(server.checkHost(''), undefined);
    throwsLike(() => server.checkHost('localhost\0\0'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message: 'Invalid name',
    });
    throwsLike(() => server.checkHost('local\0host'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message: 'Invalid name',
    });
    equal(wildcard.checkEmail('b@example.com\0'), 'b@example.com\0');
    throwsLike(() => wildcard.checkEmail('b@example.com\0\0'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message: 'Invalid name',
    });
    equal(server.checkIP('127.0.0.1'), '127.0.0.1');
    for (const invalid of [
        '',
        'not-an-ip',
        '127.0.0.1\0',
        '127.0.0.1%lo',
        '127.0.0.01',
        ' 127.0.0.1',
    ]) {
        throwsLike(() => server.checkIP(invalid), {
            name: 'TypeError',
            code: 'ERR_INVALID_ARG_VALUE',
            message: 'Invalid name',
        });
    }
});

test('X509Certificate checkHost checks SANs before all subject CNs', () => {
    const certificate = new X509Certificate(hostOrderCertificatePem);

    equal(certificate.subject, 'CN=*.wild.example.test\nCN=second.example.test');
    equal(certificate.subjectAltName, 'DNS:wild.example.test');
    equal(certificate.checkHost('wild.example.test'), 'wild.example.test');
    equal(certificate.checkHost('wild.example.test', { subject: 'always' }), 'wild.example.test');
    equal(certificate.checkHost('foo.wild.example.test'), undefined);
    equal(
        certificate.checkHost('foo.wild.example.test', { subject: 'always' }),
        '*.wild.example.test',
    );
    equal(certificate.checkHost('second.example.test'), undefined);
    equal(
        certificate.checkHost('second.example.test', { subject: 'always' }),
        'second.example.test',
    );
    equal(certificate.checkHost('second.example.test', { subject: 'never' }), undefined);
    equal(
        JSON.stringify(certificate.toLegacyObject().subject),
        '{"CN":["*.wild.example.test","second.example.test"]}',
    );
});

test('X509Certificate PEM parsing skips leading lines and reports missing end lines', () => {
    const server = new X509Certificate(serverCertificatePem);

    equal(new X509Certificate(`\n\n  hello\n${serverCertificatePem}`).subject, 'CN=localhost');
    equal(new X509Certificate(serverCertificatePem.replace(/\n/g, '\r\n')).subject, 'CN=localhost');

    for (const text of [
        '-----BEGIN CERTIFICATE-----',
        '-----BEGIN CERTIFICATE-----\n',
        `hello\n-----BEGIN CERTIFICATE-----\n`,
        serverCertificatePem.split('-----END CERTIFICATE-----')[0],
    ]) {
        throwsLike(() => new X509Certificate(text), {
            name: 'Error',
            code: 'ERR_OSSL_PEM_BAD_END_LINE',
            message: 'bad end line',
        });
    }

    throwsLike(() => new X509Certificate('garbage'), {
        name: 'Error',
        code: 'ERR_OSSL_PEM_NO_START_LINE',
    });
});

test('X509Certificate fails closed on malformed and duplicate extensions like Node', () => {
    const validCa = new X509Certificate(sameSubjectCaOnePem);
    const validLeaf = new X509Certificate(issuedCertificatePem);
    const tlsCa = new X509Certificate(caCertificatePem);

    for (const action of ['malformed', 'duplicate']) {
        for (const key of ['bc', 'ku', 'ski', 'aki']) {
            const badCa = new X509Certificate(invalidCaExtensions[action][key]);

            equal(badCa.ca, false, `CA ${key} ${action}`);
            equal(
                validLeaf.checkIssued(badCa),
                false,
                `leaf issued by invalid CA ${key} ${action}`,
            );
            equal(
                badCa.checkIssued(validCa),
                false,
                `invalid CA checked as subject ${key} ${action}`,
            );
            equal(badCa.checkIssued(badCa), false, `invalid CA self check ${key} ${action}`);

            const badLeaf = new X509Certificate(invalidLeafExtensions[action][key]);

            equal(badLeaf.ca, false, `leaf ${key} ${action}`);
            equal(badLeaf.checkIssued(validCa), false, `invalid leaf ${key} ${action}`);
            equal(validCa.checkIssued(badLeaf), false, `invalid leaf as issuer ${key} ${action}`);
            equal(badLeaf.checkIssued(badLeaf), false, `invalid leaf self check ${key} ${action}`);
        }

        for (const key of ['eku', 'san']) {
            const badServer = new X509Certificate(invalidServerExtensions[action][key]);

            equal(badServer.ca, false, `server ${key} ${action}`);
            equal(badServer.checkIssued(badServer), false, `server self check ${key} ${action}`);
            equal(badServer.checkIssued(tlsCa), false, `server check ${key} ${action}`);

            if (key === 'eku') {
                equal(badServer.keyUsage, undefined, `malformed EKU ${action}`);
                equal(badServer.subjectAltName, 'DNS:localhost, IP Address:127.0.0.1');
            } else if (action === 'malformed') {
                throwsLike(() => badServer.subjectAltName, {
                    name: 'Error',
                    code: 'ERR_CRYPTO_OPERATION_FAILED',
                    message: 'Failed to format subject alternative name',
                });
            } else {
                equal(badServer.subjectAltName, 'DNS:localhost, IP Address:127.0.0.1');
            }
        }

        for (const key of ['san', 'aia']) {
            const badAia = new X509Certificate(invalidAiaExtensions[action][key]);

            equal(badAia.ca, false, `AIA cert ${key} ${action}`);
            equal(badAia.checkIssued(badAia), false, `AIA cert self check ${key} ${action}`);

            if (key === 'san') {
                if (action === 'malformed') {
                    throwsLike(() => badAia.subjectAltName, {
                        name: 'Error',
                        code: 'ERR_CRYPTO_OPERATION_FAILED',
                        message: 'Failed to format subject alternative name',
                    });
                } else {
                    equal(badAia.subjectAltName, 'DNS:aia.example.test');
                }
            } else if (action === 'malformed') {
                equal(badAia.infoAccess, undefined);
                equal(badAia.subjectAltName, 'DNS:aia.example.test');
            } else {
                equal(
                    badAia.infoAccess,
                    'OCSP - URI:http://ocsp.example.test/\n' +
                        'OCSP - URI:http://ocsp2.example.test/\n' +
                        'CA Issuers - URI:http://ca.example.test/ca.crt',
                );
            }
        }
    }
});
