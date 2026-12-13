# tuki-streams

The WHATWG Streams Standard.

## API

`ReadableStream`, `ReadableStreamDefaultReader`, `ReadableStreamBYOBReader`,
`ReadableStreamDefaultController`, `ReadableByteStreamController`, `ReadableStreamBYOBRequest`,
`WritableStream`, `WritableStreamDefaultWriter`, `WritableStreamDefaultController`,
`TransformStream`, `TransformStreamDefaultController`, `ByteLengthQueuingStrategy` and
`CountQueuingStrategy`.

## Integration

Runtime extension name: `streams`. Required extensions: [`webidl`](../webidl) and
[`events`](../events).

Included by the standard runtime through its `streams` Cargo feature. Embedders using the
minimal core builder must register `tuki_streams::init()` and all required dependencies
(including transitive ones).

Interface shells initialize at bootstrap; the stream algorithms load on first use. Extensions
that the streams extension grants can create and inspect streams through the private
`tuki:streams/private` module. User code cannot import it.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
