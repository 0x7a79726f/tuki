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
