# tuki-console

Console formatting and output for the standard runtime.

## API

The global `console` and the `node:console` module.

## Integration

Runtime extension name: `console`. Required extensions: [`node`](../node).

Included by the standard runtime through its `console` Cargo feature. Embedders using the minimal core builder must register `tuki_console::init()` and all required dependencies (including transitive ones).

The TypeScript implementation uses Node inspection and color configuration. A native `print` operation writes formatted strings to stdout or stderr. Console is not available in a minimal runtime unless installed.

See [runtime extensions](../../docs/extensions.md).
