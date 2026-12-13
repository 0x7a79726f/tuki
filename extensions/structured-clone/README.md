# tuki-structured-clone

The HTML structured cloning API.

## API

`structuredClone(value, options)` with supported transferable values.

## Integration

Runtime extension name: `structured-clone`. Required extensions: [`webidl`](../webidl).

Included by the standard runtime through its `structured-clone` Cargo feature. Embedders using the minimal core builder must register `tuki_structured_clone::init()` and all required dependencies (including transitive ones).

This extension handles Web IDL argument conversion and installs the global. Serialization and transfer algorithms live in `tuki_core::structured_data`, so other extensions can reuse them. It does not expose a separate public serialization format.

See [runtime extensions](../../apps/website/content/docs/extensions.mdx), and [structured cloning](../../apps/website/content/docs/structured-clone.mdx).
