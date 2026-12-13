# tuki-webidl

Shared Web IDL conversion and interface helpers.

## API

No public JavaScript globals or native operations. The private modules `tuki:webidl/conversions` and `tuki:webidl/interfaces` and the shared `tuki:webidl/mime` parser are available only to authorized dependent extensions.

## Integration

Runtime extension name: `webidl`. No required extensions.

Included by the standard runtime through its `webidl` Cargo feature. Embedders using the minimal core builder must register `tuki_webidl::init()` and all required dependencies (including transitive ones).

Used by crypto, encoding, events, structured cloning, and Fetch. The MIME parser is shared with the Node extension, so `node:util` does not need Fetch installed. API implementations call converters in the order specified by their IDL declarations. Node-specific argument validation remains separate. There is no IDL parser or binding generator.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [Web IDL conversions](../../apps/website/content/docs/webidl.mdx).
