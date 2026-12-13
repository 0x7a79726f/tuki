# tuki-encoding

Web encoding APIs and reusable native codecs for binary data.

## API

`TextEncoder`, `TextDecoder`, `atob` and `btoa`. `TextEncoder.encodeInto()` and incremental decoding are supported. `TextEncoderStream` and `TextDecoderStream` live in the `encoding-streams` extension of [`tuki-streams`](../streams), so this extension does not depend on Streams.

## Integration

Runtime extension name: `encoding`. Required extensions: [`webidl`](../webidl).

Included by the standard runtime through its `encoding` Cargo feature. Embedders using the minimal core builder must register `tuki_encoding::init()` and all required dependencies (including transitive ones).

Native codecs use `encoding_rs` and separate WHATWG and Node encoding behavior. The extension grants access to shared private helpers for filesystem and Node compatibility, but does not itself install Buffer.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [encoding and binary data](../../apps/website/content/docs/encoding.mdx).
