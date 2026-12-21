# Tuki

Tuki is a JavaScript and TypeScript runtime built in Rust with [LibJS](https://github.com/LadybirdBrowser/ladybird), the JavaScript engine developed by Ladybird, and Tokio. It runs scripts and servers from the command line and can be embedded in Rust applications.

[Documentation](https://tuki.js.org/docs) · [Compatibility](https://tuki.js.org/compatibility) · [Releases](https://github.com/tukijs/tuki/releases)

> [!WARNING]
> Tuki is experimental. Node.js and Web API compatibility is incomplete. Do not use it for production workloads or to execute untrusted code.

## Installation

macOS and Linux:

```sh
curl -fsSL https://tuki.js.org/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://tuki.js.org/install.ps1 | iex
```

Prebuilt binaries are also available on [GitHub Releases](https://github.com/tukijs/tuki/releases). The installers verify the release checksums and executable version before installation.

```sh
tuki --version
tuki upgrade
```

To run Tuki with Docker:

```sh
docker run --rm ghcr.io/tukijs/tuki:latest --version
```

Images are available for Linux AMD64 and ARM64. See the [installation guide](https://tuki.js.org/docs/installation) for version selection and platform requirements.

## Getting started

Save the following as `server.ts`:

```ts
import { serve } from 'tuki:http';

const server = serve({
    port: 3000,
    fetch() {
        return new Response('Hello from Tuki');
    },
});

console.log(server.url.href);
```

```sh
tuki server.ts
```

Tuki supports ES modules, CommonJS, npm package resolution and TypeScript execution without a separate transpilation step. The standard build includes Web APIs such as Fetch, Streams, Web Crypto and WebAssembly, selected Node.js modules, and native HTTP, TCP and UDP APIs.

To ship an application as a single file that runs without Tuki installed, run
`tuki compile server.ts`. See [standalone executables](https://tuki.js.org/docs/compile).

Tuki does not include a package manager or perform TypeScript type checking at runtime. Use the [compatibility reports](https://tuki.js.org/compatibility) to check support for specific APIs and packages.

## Building from source

Install the pinned Rust toolchain and the platform dependencies listed in the [build guide](https://tuki.js.org/docs/libjs).

```sh
git clone https://github.com/tukijs/tuki.git
cd tuki
python tools/libjs/prepare_sources.py
cargo build --release --locked -p tuki-cli
./target/release/tuki examples/hello-world/index.js
```

On Windows, the executable is `target\release\tuki.exe`. Build with `--no-default-features` for a JavaScript-only configuration. Node.js and pnpm are not required to build the runtime.

## Documentation

- [Getting started](https://tuki.js.org/docs/getting-started)
- [Modules and TypeScript](https://tuki.js.org/docs/modules)
- [Node.js compatibility](https://tuki.js.org/docs/node-compat)
- [Embedding and extensions](https://tuki.js.org/docs/extensions)
- [HTTP server](https://tuki.js.org/docs/http)
- [Benchmarks](https://tuki.js.org/docs/benchmarks)

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

Tuki is licensed under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled dependencies.
