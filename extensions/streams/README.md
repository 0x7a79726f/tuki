# tuki-streams

The WHATWG Streams Standard.

## API

`ReadableStream`, `ReadableStreamDefaultReader`, `ReadableStreamBYOBReader`,
`ReadableStreamDefaultController`, `ReadableByteStreamController`, `ReadableStreamBYOBRequest`,
`WritableStream`, `WritableStreamDefaultWriter`, `WritableStreamDefaultController`,
`TransformStream`, `TransformStreamDefaultController`, `ByteLengthQueuingStrategy` and
`CountQueuingStrategy`.

The `encoding-streams` extension in this crate adds `TextEncoderStream` and
`TextDecoderStream`. It depends on [`encoding`](../encoding) and `streams`, and the standard
runtime installs it when both features are enabled.

## Integration

Runtime extension name: `streams`. Required extensions: [`webidl`](../webidl) and
[`events`](../events).

Included by the standard runtime through its `streams` Cargo feature. Embedders using the
minimal core builder must register `tuki_streams::init()` and all required dependencies
(including transitive ones).

The runtime initializes stream interfaces at startup and loads their algorithms on first use. Extensions
that the streams extension grants can create and inspect streams through the private
`tuki:streams/private` module. User code cannot import it.

Rust extensions can back a stream with a native byte source or sink. Implement
`tuki_streams::native::ByteSource` or `ByteSink`, create a handle with `readable_handle()` or
`writable_handle()`, and pass it to `createNativeReadableStream()` or
`createNativeWritableStream()`. Reads that the source can satisfy immediately complete without
a Tokio task. Piping a native readable stream into a native writable stream moves bytes in Rust
without running JavaScript for each chunk.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
