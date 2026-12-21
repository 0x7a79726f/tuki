# tuki-transpiler

The Oxc integration shared by runtime TypeScript transformation and build-time compilation of built-ins.

`transpile()` accepts source text, an identity and explicit transformation options. It returns JavaScript and an owned source map, or diagnostics. It does not type-check programs or read tsconfig files. JSX requires explicit options, and decorators are rejected. `jsx_pragma_runtime()` reports the JSX runtime that a file's leading pragma comments select, so callers can skip project configuration for such files.

The `build` module contains helpers for compiling built-in TypeScript into Cargo's output directory and recording build commit metadata. Extensions call `build::compile_directory` from their build scripts. Generated JavaScript and source maps stay in the build directory rather than the repository.

Ordinary runtime JavaScript bypasses this transformer. Disabling the core `typescript` feature removes the runtime dependency on this crate, while Cargo can still use it as a build dependency.

See [module loading and TypeScript](../../apps/website/content/docs/modules.mdx) and [build metadata](../../apps/website/content/docs/builds.mdx).
