# tuki-http

A standalone HTTP/1.1 server backed by Hyper and Tokio. Use the Fetch Request
and Response types rather than a separate Node HTTP message model.

## Quick start

```ts
import { serve } from 'tuki:http';

const server = serve({
    port: 3000,
    hostname: '127.0.0.1',
    async fetch(req, server) {
        return Response.json({ url: req.url, peer: server.requestIP(req) });
    },
});

console.log(server.url.href);
```

For manual control, construct a Server without starting it:

```ts
import { Server } from 'tuki:http';

const server = new Server({ fetch: () => new Response('hello') });
server.listen(0, '127.0.0.1');
server.reload({ fetch: () => new Response('updated') });
await server.stop();
```

## API

- serve(options): creates and starts a Server synchronously; binding errors throw.
- new Server(options?): creates an unbound instance.
- listen(port?, hostname?): binds and starts accepting requests; returns the server.
- port, hostname, protocol, url, listening: actual bound address and lifecycle.
- pendingRequests: exchanges still being processed or streamed.
- requestIP(request): socket peer address, port, and IPv4/IPv6 family, or null.
  Forwarded headers are deliberately not trusted.
- fetch(input, init?): invokes the handler directly for testing, without network IO.
- reload({ fetch?, error? }): updates the handlers without rebinding.
- ref()/unref(): control the listener and dispatch queue's event-loop references.
  Existing referenced application work may continue to keep the runtime alive.
- stop(force = false): stop accepting, gracefully drain connections; force closes them.
  Returns a promise for shutdown. Do not await graceful stop from the handler of an
  unfinished request; it waits for that response. A stopped instance can listen again.

Options: port (default 3000, 0 for ephemeral), hostname (default 0.0.0.0),
fetch, optional error callback, maxConnections (default 1024). Handler errors
or invalid responses become a generic 500 if the error callback does not
return a valid Response.

The server dispatches requests via a bounded channel. Hyper parses HTTP messages
and schedules connections on Tokio. JavaScript runs on the owning VM. Request
bodies use the existing native ReadableStream source and responses use a bounded
native writable sink, with backpressure. Dropping the host supervisor cancels its
connection tasks. The request signal is aborted on an incomplete exchange.

## Scope

The server supports HTTP/1.1 over TCP.
TLS listeners, HTTP/2, upgrades, WebSocket, Unix sockets, routing, idle timeout
controls, exact status reason phrases, trailers, and Node's http module are deferred.
Hyper controls hop-by-hop headers and response framing; explicit Content-Length
is removed for streamed responses except HEAD. The request head timeout is 10 seconds.
GET/HEAD bodies are not exposed. No implicit global server, worker pool or CLI mode.
The server API is inspired by Bun, not a drop-in Bun server implementation.

## Integration

Runtime extension name and Cargo feature: http. The standard runtime includes
it by default. Minimal embedders register tuki_http::init() with fetch, streams,
events and url (and their transitive dependencies). Native operations remain private.

Passing `tls`, `unix` or `websocket` options throws before binding a listener.
