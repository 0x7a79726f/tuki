# Shared TLS implementation

There is no public tuki:tls module. The private tuki:tls/private module
normalizes configuration and builds reusable Rustls contexts. TCP, HTTP,
Fetch and node:tls use those contexts. TCP/HTTP handshakes are nonblocking; TCP accepts at most 128 simultaneous pending handshakes per listener,
and HTTPS is passed to Hyper's HTTP/1.1 or HTTP/2 dispatcher according to the negotiated protocol.

```js
import { readFileSync } from 'node:fs';
import { serve } from 'tuki:http';

const server = serve({
    port: 8443,
    tls: {
        key: readFileSync('key.pem'),
        cert: readFileSync('cert.pem'),
    },
    fetch: () => new Response('HTTPS'),
});
console.log(server.url.href);
```

```js
import { connect } from 'tuki:tcp';
const socket = await connect({
    hostname: 'example.com',
    port: 443,
    tls: true,
    socket: {
        open(socket) {
            socket.write('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n');
        },
        data(socket, bytes) {
            console.log(new TextDecoder().decode(bytes));
        },
    },
});
```

`fetch(url, {tls: {ca}})` uses a separate Reqwest client for a custom TLS
policy. Default Fetch pooling and verification remain unchanged. By default,
clients verify both certificate chains and hostnames against WebPKI roots.
Custom CA material replaces the default roots. Explicit rejectUnauthorized:
false disables identity verification, but not proof-of-possession checks.
Use it only in controlled tests. PEM material may be strings or buffer views;
certificate chains and CA bundles may be arrays. Only one private key and ASCII ALPN identifiers are supported. TLS 1.2 and 1.3, strict mTLS,
SNI on clients, and ALPN on raw sockets are supported.

node:tls derives TLSSocket from node:net.Socket and Server from
node:net.Server. Initial support covers connect/createServer, SecureContext,
secureConnect/secureConnection/tlsClientError, peer metadata and stream I/O.
Dynamic SNI certificate selection,
encrypted PEM keys, PFX, custom checkServerIdentity callbacks, optional
unverified client certificates, session APIs, OpenSSL-specific configuration,
full X509 certificate fields and HTTP-specific servername
overrides are not implemented. Do not infer Node parity from the initial API
shape. An omitted or null session option is accepted; serialized Node/OpenSSL
sessions are not supported. UDP requires DTLS and rejects a non-false tls option.

## STARTTLS

`tls.connect({ socket, ca, servername })` upgrades an already connected
plaintext net.Socket; `new tls.TLSSocket(socket, { isServer: true, key, cert })`
performs the server-side upgrade. Both reuse the existing TCP connection.
The original socket stops plaintext reads and writes immediately, flushes
queued writes, and transfers unread bytes to TLS in order. Closing either
socket closes the underlying connection. Do not continue using the original
socket for application I/O.

The caller must consume exactly the plaintext negotiation bytes before
upgrading. If a data event contains extra ciphertext, call socket.unshift()
with the unread suffix before the upgrade. Socket upgrades require an
already connected, open byte-mode net.Socket without a decoder, active
pipes, or corked writes. Generic Duplex, upgrading a connecting socket,
and full Node lifecycle parity are not yet supported.
