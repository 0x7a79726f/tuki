# Tuki

Tuki is an experimental JavaScript and TypeScript runtime written in Rust, powered by
[Ladybird's LibJS](https://github.com/LadybirdBrowser/ladybird) and Tokio. Run it as a
standalone executable or embed it in a Rust application with selected API extensions.

> [!WARNING]
> Tuki is experimental and **not production-ready**. APIs and behavior may change without notice, and compatibility with Node.js and Web standards is incomplete. Do not use Tuki for production workloads or to execute untrusted code.

## Build and run

Install the pinned Rust toolchain and the platform compiler and linker described in the
[build guide](apps/website/content/docs/libjs.mdx). Cargo downloads checksum-verified native
archives. Node.js and pnpm are not required to build or run Tuki.

```sh
git clone https://github.com/tukijs/tuki.git
cd tuki
cargo build --release -p tuki-cli
./target/release/tuki example.ts
```

On Windows, use `.\target\release\tuki.exe`. Add `--no-default-features` when building a
JavaScript-only executable.

## Status and documentation

Tuki supports ES modules, CommonJS, package resolution, and selected Web and Node.js APIs.
The Fetch interfaces (`Headers`, `Request`, `Response`, and `FormData`) and an initial
HTTP(S) `fetch()` client are available. Tuki is not a drop-in replacement for Node.js
or a browser. Networking modules, native addons, Node-API, and runtime TypeScript type
checking remain unsupported.

- [Getting started](apps/website/content/docs/getting-started.mdx)
- [Modules and TypeScript](apps/website/content/docs/modules.mdx)
- [Embedding and extensions](apps/website/content/docs/extensions.mdx)
- [Supported Node.js APIs](apps/website/content/docs/node-compat.mdx)
- [Compatibility reports and scoring](apps/website/content/docs/compatibility-reporting.mdx)
- [Testing](apps/website/content/docs/runtime-testing.mdx)
- [Benchmark methods and results](apps/website/content/docs/benchmarks/index.mdx)

The [Fumadocs website](apps/website/README.md) serves documentation at `/docs` and reports at
`/compatibility`. Reports include missing APIs, failures, blocked tests, and incomplete runs.
Test success and API implementation coverage are separate measurements.

Tuki is licensed under [MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md).

### HTTP server

```ts
import { serve } from 'tuki:http';
const server = serve({ port: 3000, fetch: () => new Response('Hello from Tuki') });
console.log(server.url.href);
```

The initial HTTP server supports HTTP/1.1 and native streaming bodies. See the [HTTP extension](extensions/http/README.md) for scope and lifecycle controls.
