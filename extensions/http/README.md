# HTTP transport

Tuki's Fetch-style server uses Hyper for HTTP/1.1 and HTTP/2. Both
`serve(options)` and `new Server(options)` from `tuki:http` accept a `version` option:

| version     | Plaintext                          | TLS                            |
| ----------- | ---------------------------------- | ------------------------------ |
| 1 (default) | HTTP/1.1                           | HTTP/1.1                       |
| 2           | HTTP/2 prior knowledge (h2c)       | HTTP/2 negotiated with ALPN    |
| "auto"      | HTTP/1.1 or HTTP/2 prior knowledge | ALPN negotiates h2 or http/1.1 |

HTTP/1.1 WebSocket upgrades use `server.upgrade(request)` with `ws` callbacks.
See the [WebSocket guide](https://tuki.js.org/docs/websocket) for handlers, limits and socket methods.
Upgraded connections count against the connection limit and are drained on graceful shutdown.
HTTP/1.1 Upgrade to h2c is not supported. The `version` option determines ALPN
for the server. Custom ALPN settings are rejected. There is no HTTP/3 or QUIC API.

The Node HTTP/1.1 adapter uses Node-compatible TCP/TLS sockets and httparse
for request/response heads. It supports streaming bodies, chunked transfer,
Content-Length validation, informational responses, and raw socket handoff
for Upgrade and CONNECT. Server connections support sequential HTTP/1.1 keep-alive. Agent connection reuse,
pipelining, detailed timeout policies and full Node error/lifecycle parity remain incomplete.

The Node HTTP/2 adapter uses persistent Hyper client sessions and the shared
server dispatcher. It supports multiplexed requests, stream responses and
the request/response compatibility API, plus TLS ALPN. HTTP/2 settings
updates, ping, GOAWAY details, stream IDs, full server session lifecycle,
trailers, server push, extended CONNECT, custom socket factories and exact
Node compatibility are not yet supported. The HTTP/1 fallback of the
secure HTTP/2 server uses the shared Hyper dispatcher, not the raw socket
upgrade adapter.

See the [HTTP server guide](https://tuki.js.org/docs/http) and [compatibility reports](https://tuki.js.org/compatibility) for API usage and measured package support.
