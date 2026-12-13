# tuki-fetch

The object and body interfaces from the [Fetch Standard](https://fetch.spec.whatwg.org/)
and `FormData` from the XMLHttpRequest Standard. Network fetching is not implemented yet.

## API

`Headers`, `Request`, `Response`, and `FormData` are installed as globals.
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

There is no global `fetch()`, HTTP client, or HTTP server yet. Request URLs and
redirect targets must be absolute because Tuki has no document base URL. The
request and response header guards do not filter forbidden header names, following
other standalone JavaScript runtimes; the immutable and no-CORS guards still apply.
FormData does not accept DOM forms.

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

The `tuki:fetch/*` modules and native operations are private to the extension.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
