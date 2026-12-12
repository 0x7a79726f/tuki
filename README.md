# Tuki

A lightweight, embeddable JavaScript and TypeScript runtime built with Rust and LibJS, the JavaScript engine of the Ladybird browser.

[![CI](https://github.com/twlite/tuki/actions/workflows/ci.yml/badge.svg)](https://github.com/twlite/tuki/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Tuki can be used as a standalone runtime or embedded into Rust applications. Its core is independent of standard library implementations, allowing embedders to control which APIs are available in each runtime instance.

## Features

- JavaScript and TypeScript execution
- ECMAScript modules and CommonJS
- Node.js-compatible package resolution and selected built-in APIs
- Native source map support
- Asynchronous native operations powered by Tokio
- Configurable runtime extensions
- No Node.js dependency at build time or runtime
- Linux and macOS support. Windows is not supported yet.

## Getting started

Building needs Rust, Clang, CMake 3.30 or newer, and Python 3. See
[the JavaScript engine](docs/libjs.md) for the exact requirements. Build Tuki from source:

```sh
git clone https://github.com/twlite/tuki.git
cd tuki
python3 tools/libjs/bootstrap.py
cargo build --release -p tuki-cli
```

The bootstrap script fetches the pinned LibJS sources and builds the native libraries
they need. Run it again when the pinned revisions change. The resulting executable
needs none of these tools.

Create an `example.ts` file:

```ts
const greet = (name: string) => `Hello, ${name}!`;

console.log(greet('Tuki'));
```

Run it:

```sh
./target/release/tuki example.ts
```

To build without runtime TypeScript support:

```sh
cargo build --release -p tuki-cli --no-default-features
```

## Embedding

Use the standard runtime with its built-in extensions:

```rust
let mut runtime = tuki_runtime::builder().build()?;

runtime.execute_main_module("example.ts").await?;
```

Alternatively, construct a minimal runtime and register only the extensions your application needs:

```rust
use tuki_core::Tuki;

let mut runtime = Tuki::builder()
    .extension(tuki_timers::init())
    .build()?;
```

## Architecture

Tuki separates the JavaScript engine and execution lifecycle from host API implementations.

| Crate             | Responsibility                                           |
| ----------------- | -------------------------------------------------------- |
| `tuki-core`       | Engine, event loop, module loading and native operations |
| `tuki-runtime`    | Standard runtime and extension composition               |
| `tuki-transpiler` | TypeScript transformation                                |
| `tuki-cli`        | Standalone executable                                    |

Standard APIs are implemented as separate extensions. Applications can also implement their own extensions with synchronous and asynchronous Rust operations, JavaScript modules and per-runtime native state.

## Compatibility

Tuki implements selected Node.js and Web APIs, including timers, filesystem operations, console, encoding, Web Crypto, `node:crypto`, Buffer and process.

Node.js compatibility is tested against Node.js itself through differential tests and npm package smoke tests.

Tuki is under active development and is not currently a drop-in replacement for Node.js.

## Testing

Public runtime behavior uses standalone JavaScript tests. Rust tests cover engine,
extension, embedding, and CLI contracts.

```sh
cargo test --workspace
pnpm test:runtime
pnpm test:runtime --filter crypto
pnpm test:runtime --runtime ./target/release/tuki
pnpm test:differential
pnpm test:npm:install
pnpm test:npm
pnpm test:wpt
```

Without `--runtime`, JavaScript test commands build a debug CLI once. An explicit
executable is used without rebuilding. Differential and npm tests require Node.js
24.22.1. npm installation is separate and uses the existing frozen lockfile.
See [runtime testing](docs/runtime-testing.md) for feature configurations, harness
self-checks, offline execution, and migration coverage.

## Documentation

- [The JavaScript engine](docs/libjs.md)
- [Runtime extensions](docs/extensions.md)
- [Module loading and TypeScript](docs/modules.md)
- [Node.js compatibility](docs/node-compat.md)
- [Encoding and binary data](docs/encoding.md)
- [Cryptography](docs/crypto.md)
- [Structured cloning](docs/structured-clone.md)
- [Events and abort signals](docs/events.md)
- [Web IDL conversions](docs/webidl.md)
- [Builds and diagnostics](docs/builds.md)
- [Runtime testing](docs/runtime-testing.md)
- [Benchmarks](docs/node-compat-benchmarks.md)

## License

[MIT](LICENSE). Tuki executables include third-party code under other licenses. See
[third-party notices](THIRD_PARTY_NOTICES.md).
