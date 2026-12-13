# tuki-blob

`Blob` and `File` from the File API, and object URLs.

## API

`Blob`, `File`, and, through the `blob-url` extension, `URL.createObjectURL()` and
`URL.revokeObjectURL()`.

## Integration

Runtime extension name: `blob`. Required extensions: [`webidl`](../webidl),
[`encoding`](../encoding), and [`streams`](../streams), with their own dependencies.

The `blob-url` extension in this crate adds the `URL` static methods. It depends on `blob`
and [`url`](../url), so neither of those depends on the other. The standard runtime installs
both through its `blob` and `url` Cargo features. Embedders using the minimal core builder
register `tuki_blob::init()` and, for object URLs, `tuki_blob::url::init()`.

Blob contents are immutable Rust data shared between blobs, slices, streams, structured
clones, and object URL entries, so none of these copy bytes. Reading contents into
JavaScript copies them once. Object URLs belong to their runtime and are released when it
is dropped. `tuki_blob::resolve_object_url()` returns the contents behind an object URL for
future URL fetching.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
