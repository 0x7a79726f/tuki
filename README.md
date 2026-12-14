# Tuki

Tuki is an experimental JavaScript and TypeScript runtime written in Rust, powered by
[Ladybird's LibJS](https://github.com/LadybirdBrowser/ladybird) and Tokio. Run it as a
standalone executable or embed it in a Rust application with selected API extensions.

> [!WARNING]
> Tuki is experimental and **not production-ready**. APIs and behavior may change without notice, and compatibility with Node.js and Web standards is incomplete. Do not use Tuki for production workloads or to execute untrusted code.

## Install from a release

Once a release has been published, download the appropriate archive from
[GitHub Releases](https://github.com/tukijs/tuki/releases) or use an installer.

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/tukijs/tuki/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/tukijs/tuki/main/scripts/install.ps1 | iex
```

Installers verify the release SHA-256 manifest and executable version. They install under
`~/.tuki/bin` by default and print PATH instructions when needed. You can inspect the
[shell installer](scripts/install.sh) or [PowerShell installer](scripts/install.ps1) first.

```sh
tuki --version
tuki upgrade
tuki upgrade --version 0.1.0
```

The Docker image, once published, is available as `ghcr.io/tukijs/tuki`.
See [installation and distribution](apps/website/content/docs/installation.mdx).

## Build and run

Install the pinned Rust toolchain and the platform compiler and linker described in the
[build guide](apps/website/content/docs/libjs.mdx). Cargo downloads checksum-verified native
archives. Node.js and pnpm are not required to build or run Tuki.

```sh
git clone https://github.com/tukijs/tuki.git
cd tuki
python tools/libjs/prepare_sources.py
cargo build --release --locked -p tuki-cli
./target/release/tuki examples/hello-world/index.js
```

On Windows, use `.\target\release\tuki.exe`. Add `--no-default-features` when building a
JavaScript-only executable.

## Status and documentation

Tuki implements the following API families:

- ES modules, CommonJS, npm package resolution and TypeScript transformation.
- Fetch, Web Streams, Web Crypto, Blob, URL, workers and WebAssembly.
- Native HTTP, TCP and UDP APIs, including TLS and HTTP/2.
- Selected Node.js APIs, including filesystem, networking, streams, child processes, worker threads, async context, SQLite and partial Node-API native addon loading.
- An embeddable Rust runtime with configurable extensions and host-driven Fetch dispatch.

These are implementation areas, not claims of full conformance. Tuki is not a drop-in replacement for Node.js or a browser. It does not provide a package manager, runtime TypeScript typechecking or a hardened security sandbox.

- [Getting started](apps/website/content/docs/getting-started.mdx)
- [Modules and TypeScript](apps/website/content/docs/modules.mdx)
- [Embedding and extensions](apps/website/content/docs/extensions.mdx)
- [Node.js compatibility](apps/website/content/docs/node-compat.mdx)
- [Networking](apps/website/content/docs/networking.mdx)
- [Workers](apps/website/content/docs/workers.mdx)
- [SQLite and Web Storage](apps/website/content/docs/storage.mdx)
- [Native addons](apps/website/content/docs/native-addons.mdx)
- [WebAssembly](apps/website/content/docs/wasm.mdx)
- [Embedded Fetch dispatch](apps/website/content/docs/embedded-fetch.mdx)
- [Compatibility reports and scoring](apps/website/content/docs/compatibility-reporting.mdx)
- [Testing](apps/website/content/docs/runtime-testing.mdx)
- [Benchmark methods and results](apps/website/content/docs/benchmarks/index.mdx)

The [Fumadocs website](apps/website/README.md) serves documentation at `/docs` and reports at
`/compatibility`. Reports include missing APIs, failures, blocked tests, and incomplete runs.
Test success and API implementation coverage are separate measurements.

See [contributing](CONTRIBUTING.md) and [security policy](SECURITY.md).

Tuki is licensed under [MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md).

### HTTP server

```ts
import { serve } from 'tuki:http';
const server = serve({ port: 3000, fetch: () => new Response('Hello from Tuki') });
console.log(server.url.href);
```

The HTTP server supports HTTP/1.1, HTTP/2, TLS and native streaming bodies. See the [HTTP extension](extensions/http/README.md) for scope and lifecycle controls.
