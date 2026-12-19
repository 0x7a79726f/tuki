# tuki-fetch

The object and body interfaces from the [Fetch Standard](https://fetch.spec.whatwg.org/),
`EventSource` from the HTML Standard, and `FormData` from the XMLHttpRequest Standard.
Includes the standalone HTTP(S) client.

## API

`Headers`, `Request`, `Response`, `FormData`, and `EventSource` are installed as globals.
Request and Response support cloning, body streams, `bodyUsed`, and the
`arrayBuffer()`, `blob()`, `bytes()`, `formData()`, `json()`, `text()`, and
`textStream()` body methods. Bodies accept strings, buffer sources, blobs,
URL search parameters, form data, and readable streams.

```js
const request = new Request('https://example.com/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Tuki' }),
});

console.log(await request.json());
console.log(await Response.json({ ok: true }).text());
```

Global `fetch()` accepts HTTP(S), `data:`, `blob:` and `file:` URLs. For HTTP requests it resolves when response headers arrive.
Request URLs must be absolute because Tuki has no document base URL. HTTP redirects
can use relative Location values. HTTP serving is provided separately by [`tuki:http`](../http). The
request and response header guards do not filter forbidden header names, following
other standalone JavaScript runtimes. The immutable and no-CORS guards still apply.
FormData does not accept DOM forms.

`EventSource` accepts absolute HTTP(S) URLs, dispatches UTF-8 server-sent events as `MessageEvent` instances, and reconnects after a stream ends. It sends `Last-Event-ID` when reconnecting and stops when the server responds with `204`. Call `close()` to abort the request and stop reconnecting. The runtime has no ambient cookie jar or browser CORS enforcement.

## HTTP transport

```js
const response = await fetch('https://example.com', {
    signal: AbortSignal.timeout(5000),
});
if (!response.ok) throw new Error('HTTP ' + response.status);
console.log(await response.text());
```

A lazily initialized reqwest client per runtime pools connections, uses Rustls
certificate verification, and decodes gzip, deflate, Brotli and Zstandard
responses. A native byte source exposes the HTTP body through Web Streams, which handle backpressure, BYOB reads and cancellation.
Response headers are immutable. The response retains the URL, status, redirect history and duplicate `Set-Cookie` fields. The transport handles relative redirects, the
three redirect modes, method rewriting, cross-origin credential stripping and
a 20-redirect limit. AbortSignal cancels the exchange and errors the body with
the original abort reason.

Uploads are buffered before transmission, including ReadableStream bodies. Streaming request bodies require `duplex: 'half'`. There is no browser CORS enforcement, ambient cookie jar, cache, proxy support or integrity verification.
Nonempty integrity metadata is rejected. Reqwest may remove Content-Encoding
and Content-Length when decoding. `statusText` uses the canonical reason phrase.
Transport errors reject `fetch()` with a `TypeError`. HTTP error status codes resolve to a response.

## Integration

Runtime extension name: `fetch`. Required extensions: [`webidl`](../webidl),
[`events`](../events), [`encoding`](../encoding), [`url`](../url),
[`streams`](../streams), and [`blob`](../blob).

Included by the standard runtime through its `fetch` Cargo feature. Embedders
using the minimal core builder must register `tuki_fetch::init()` and its
required extensions.

The interfaces are implemented in TypeScript and use the shared Web IDL
conversions. Body algorithms load on first use. Bodies backed by strings, byte
arrays, or blobs can be consumed without allocating a stream. Multipart parsing
runs in Rust, where file entries share slices of the parsed body buffer. Multipart
encoding uses shared blob parts for file contents.

The `tuki:fetch/*` modules and native operations are private to the extension and explicitly granted dependents.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).

## Local URLs

`fetch(blobURL)` resolves an object URL in its owning runtime, retains its Blob MIME type and streams shared native chunks. Revoked URLs reject new requests. Blob fetch supports GET and single byte ranges. Tuki also supports `file:` URLs for local regular files using GET and HEAD, with single byte ranges for GET. Files stream from disk instead of buffering the entire body. Missing files, unsupported methods and invalid ranges reject with TypeError. HTTP redirects to local schemes remain disallowed. File fetch is a Tuki extension, not Node Fetch parity.

## Data URLs

`data:` URLs support percent-encoded and Base64 payloads. Fetch percent-decodes the body before Base64 decoding, derives the response content type from the URL, and uses `text/plain;charset=US-ASCII` when the media type is missing or invalid. Fragments are excluded from the response body. Malformed URLs and Base64 payloads reject.

The WebSocket client uses Tokio and Tungstenite for WS/WSS. It shares its native
transport with the HTTP server and exposes global `WebSocket` and `CloseEvent` interfaces.
See the [WebSocket guide](https://tuki.js.org/docs/websocket) for client and server examples.
