# Tuki

A lightweight, embeddable JavaScript and TypeScript runtime written in Rust, powered by [LibJS](https://github.com/LadybirdBrowser/ladybird), the JavaScript engine of the Ladybird browser.

[![CI](https://github.com/tukijs/tuki/actions/workflows/ci.yml/badge.svg)](https://github.com/tukijs/tuki/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Tuki runs scripts as a standalone executable or as a library embedded in Rust applications. It uses LibJS through Ladybird's Rust embedding API, Tokio for asynchronous native work, and its own host event loop and module loader. Standard APIs are separate, statically linked extensions that embedders can select per runtime instance.

The project is experimental. Its goals are low startup latency, low memory consumption, embeddability and standards compliance. It prioritizes Web APIs where a standard exists, with Node.js compatibility for existing packages.

## Features

- JavaScript and TypeScript execution
- ECMAScript modules and CommonJS
- Node.js-compatible package resolution and selected built-in APIs
- Native source map support
- Asynchronous native operations powered by Tokio
- Configurable runtime extensions
- No Node.js dependency at build time or runtime
- Builds for Linux, macOS and Windows x64, with platform-specific requirements and validation status documented in [the engine guide](docs/libjs.md)

## Getting started

Building requires the pinned Rust toolchain and Clang (plus the platform linker and SDK). See [the engine guide](docs/libjs.md) for prerequisites.

```sh
git clone https://github.com/tukijs/tuki.git
cd tuki
cargo build --release -p tuki-cli
```

Cargo downloads checksum-pinned native libraries through [libjs-sys](https://github.com/tukijs/libjs-sys). No separate bootstrap, CMake, Ninja or Python is required for the default native archive build. Cargo still compiles the Rust engine, Tuki's LibCore bridge and Ada URL. To build native dependencies locally, set `LIBJS_FROM_SOURCE=1` or enable `libjs-from-source`. On Windows, follow the [native Windows setup](docs/libjs.md#native-windows-setup) and run `target\release\tuki.exe`.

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

Run the standard runtime on its owning thread inside an active Tokio runtime:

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

LibJS executes JavaScript and promise jobs. Tokio performs asynchronous host work. Tuki owns module resolution, host task scheduling, runtime liveness and microtask checkpoints. Oxc transforms TypeScript and provides source maps; ordinary JavaScript is executed without transformation.

### Crates

| Crate                                     | Responsibility                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| [tuki-core](crates/tuki-core)             | Engine lifecycle, event loop, module loading, native operations and state |
| [tuki-runtime](crates/tuki-runtime)       | Standard runtime and extension composition                                |
| [tuki-cli](crates/tuki-cli)               | Standalone executable                                                     |
| [tuki-macros](crates/tuki-macros)         | Native operation bindings and extension registration                      |
| [tuki-transpiler](crates/tuki-transpiler) | Runtime TypeScript and build-time compilation of built-ins                |

### Extensions

| Extension                                       | Responsibility                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| [console](extensions/console)                   | Console output and formatting                                         |
| [crypto](extensions/crypto)                     | Web Crypto and native cryptography                                    |
| [encoding](extensions/encoding)                 | Text encoding and Base64                                              |
| [events](extensions/events)                     | DOM events and abort signals                                          |
| [fs](extensions/fs)                             | File reads and writes                                                 |
| [node](extensions/node)                         | Buffer, process, Node modules and separate crypto and URL descriptors |
| [structured-clone](extensions/structured-clone) | Structured cloning                                                    |
| [timers](extensions/timers)                     | Timers and promise timers                                             |
| [url](extensions/url)                           | URLs, search parameters, URL patterns and IDNA                        |
| [webidl](extensions/webidl)                     | Shared internal Web IDL conversions                                   |

Extensions can define synchronous and asynchronous Rust operations, JavaScript modules and per-runtime native state. See [extension authoring](docs/extensions.md). The [external extension fixture](tests/extension-fixture) tests the public embedding contract.

Selecting extensions controls installed APIs but does not create a hardened security sandbox.

## Compatibility

Tuki implements selected Node.js and Web APIs, including timers, filesystem operations, console, encoding, URLs, URL patterns, Web Crypto,
`node:crypto`, `node:url`, `node:querystring`, Buffer and process. See [URLs](docs/url.md).

Node.js compatibility is tested against Node.js itself through differential tests and npm package smoke tests.

Tuki is under active development and is not currently a drop-in replacement for Node.js. Native addons, Node-API, HTTP imports and runtime TypeScript type checking are not supported. The runtime does not yet provide a general HTTP server or Fetch implementation. See [module limitations](docs/modules.md) and individual extension documentation for details.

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

## Support

If you find Tuki useful and would like to support its development, you can contribute through [Patreon](https://www.patreon.com/twlite) or [Buy Me Momo](https://buymemomo.com/twilight).

## License

[MIT](LICENSE). Tuki executables include third-party code under other licenses. See
[third-party notices](THIRD_PARTY_NOTICES.md).
