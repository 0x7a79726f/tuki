# Tuki

Tuki is a lightweight JavaScript and TypeScript runtime written in Rust, powered by QuickJS.

```sh
cargo build -p tuki-cli --release
./target/release/tuki application.ts
```

Runtime TypeScript support is enabled by default. Use `--no-default-features` for a
JavaScript-only executable. Built-ins are compiled from TypeScript by Cargo in either
configuration. Building Tuki does not require Node.js or a JavaScript package manager.

For embedding, use the standard runtime builder:

```rust
let mut runtime = tuki_runtime::builder().build()?;
```

`tuki-core::Tuki::builder()` constructs a minimal engine. Optional API extensions live
under `extensions/`. See [extensions](docs/extensions.md) for crate boundaries, native
state, feature selection, and a complete external extension example.

ESM packages installed in local `node_modules` directories can be imported by name.
Package exports, imports, conditions, and pnpm symlinks are supported. JSON modules use
`with { type: 'json' }`. CommonJS execution and ESM/CommonJS interoperability are not
implemented. Package resolution is enabled by the standard runtime builder. Minimal core
runtimes opt in with `.package_resolution(true)`.

See [module loading and TypeScript](docs/modules.md) for the source pipeline,
build process, native source maps, supported formats, and compatibility limits.

Use pnpm for JavaScript tooling. The pnpm workspace currently contains only the private
root package. Rust crates are managed by Cargo.

```sh
pnpm install --frozen-lockfile
pnpm format
pnpm format:check
pnpm typecheck
```

`pnpm format` runs Oxfmt and Rust formatting. Oxfmt uses four-space JavaScript indentation,
single quotes, and a 100-character print width. Logical spacing and embedded JavaScript test
strings must also follow `AGENTS.md`.

The root `tsconfig.json` configures editor checking for built-ins and the test extension.
It maps Tuki module specifiers and Node aliases to their TypeScript implementations and
includes native operation declarations. Open the repository root in your editor so its
TypeScript language server uses this project. Restart the language server after adding
or changing the configuration if diagnostics remain stale.

`pnpm typecheck` checks the same project without emitting files. These types support
built-in development and do not provide a complete runtime API declaration package.
The configuration uses non-strict checking for the existing JavaScript-style implementations
and standard Web declarations for shared interface types. Available globals still depend
on installed runtime extensions. Tuki's module loader does not read this configuration.

See [runtime testing](docs/runtime-testing.md) for integration coverage, validation
commands, microtask and rejection behavior, and current limitations.

See [encoding and binary data](docs/encoding.md) for Web encoding APIs, Buffer,
filesystem binary behavior, and compatibility boundaries.
