# HTTP transport

Tuki's Fetch-style server uses Hyper for HTTP/1.1 and HTTP/2. Both
serve(options) and new Server(options) accept a version option:

| version     | Plaintext                          | TLS                            |
| ----------- | ---------------------------------- | ------------------------------ |
| 1 (default) | HTTP/1.1                           | HTTP/1.1                       |
| 2           | HTTP/2 prior knowledge (h2c)       | HTTP/2 negotiated with ALPN    |
| "auto"      | HTTP/1.1 or HTTP/2 prior knowledge | ALPN negotiates h2 or http/1.1 |

HTTP/1.1 Upgrade to h2c is not supported. The version option determines ALPN
for the server; custom ALPN settings are rejected. There is no HTTP/3 or QUIC API.

The Node HTTP/1.1 adapter uses the existing Node TCP/TLS sockets and httparse
for request/response heads. It supports streaming bodies, chunked transfer,
Content-Length validation, informational responses, and raw socket handoff
for Upgrade and CONNECT. The initial adapter deliberately uses one request
per connection: Agent connection reuse, pipelining, detailed timeout
policies, and full Node error/lifecycle parity are not implemented.

The Node HTTP/2 adapter uses persistent Hyper client sessions and the shared
server dispatcher. It supports multiplexed requests, stream responses and
the request/response compatibility API, plus TLS ALPN. HTTP/2 settings
updates, ping, GOAWAY details, stream IDs, full server session lifecycle,
trailers, server push, extended CONNECT, custom socket factories and exact
Node compatibility are not yet supported. The HTTP/1 fallback of the
secure HTTP/2 server uses the shared Hyper dispatcher, not the raw socket
upgrade adapter.

These are initial implementations; npm compatibility must be verified by
running the actual packages.
