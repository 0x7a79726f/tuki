# Tuki

Tuki is a tiny JavaScript runtime written in Rust, powered by quickjs.

Use pnpm for JavaScript development tooling. The pnpm workspace currently contains only the
private root tooling package; the Rust crates remain in the Cargo workspace.

```sh
pnpm install --frozen-lockfile
pnpm format
pnpm format:check
```

`pnpm format` runs Oxfmt and Rust formatting. Oxfmt uses four-space JavaScript indentation,
single quotes, and a 100-character print width. Logical spacing and embedded JavaScript test
strings must also follow `AGENTS.md`.

See [runtime testing](docs/runtime-testing.md) for integration coverage, validation
commands, microtask and rejection behavior, and current limitations.

See [encoding and binary data](docs/encoding.md) for Web encoding APIs, Buffer,
filesystem binary behavior, and compatibility boundaries.
