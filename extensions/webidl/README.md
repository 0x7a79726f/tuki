# tuki-webidl

Shared Web IDL conversion and interface helpers.

## API

No public JavaScript globals or native operations. The private modules `tuki:webidl/conversions` and `tuki:webidl/interfaces` and the shared `tuki:webidl/mime` parser are available only to authorized dependent extensions.

## Integration

Runtime extension name and Cargo feature: `webidl`. It has no extension dependencies. The standard runtime enables it through its dependent APIs. Minimal embedders register `tuki_webidl::init()` explicitly.

Used by crypto, encoding, events, structured cloning, and Fetch. The MIME parser is shared with the Node extension, so `node:util` does not need Fetch installed. API implementations call converters in the order specified by their IDL declarations. Node-specific argument validation remains separate. There is no IDL parser or binding generator.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [Web IDL conversions](../../apps/website/content/docs/webidl.mdx).
