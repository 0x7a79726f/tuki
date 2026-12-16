# Tuki

Tuki is a lightweight, embeddable JavaScript and TypeScript runtime written in Rust, powered by LibJS (Ladybird's JavaScript engine) through `libjs_rust::api` and Tokio.

The project prioritizes low startup latency, low memory consumption, predictable execution, embeddability, and standards compliance.

## Engineering guides

Before making changes, read the guides relevant to the task. Read every applicable guide when a change crosses subsystem boundaries. For code changes, also read the testing guide. The guides contain repository instructions, not optional background material.

| Guide | Read when working on |
| --- | --- |
| [Architecture](docs/engineering/architecture.md) | Runtime core, LibJS, embedding, CLI, process APIs, build metadata, dependencies, platform support |
| [Event loop](docs/engineering/event-loop.md) | Scheduling, timers, async operations, microtasks, cancellation, runtime liveness |
| [Module system](docs/engineering/module-system.md) | Extension registration, module resolution, ESM, CommonJS, loaders, TypeScript, source maps, private modules |
| [Extensions](docs/engineering/extensions.md) | Native operations, built-in JS/TS APIs, primordials, Web IDL, events, structured cloning, crypto, error handling |
| [Security](docs/engineering/security.md) | Native capabilities, unsafe Rust, isolation, untrusted input, access control |
| [Performance](docs/engineering/performance.md) | Startup, memory, allocations, hot paths, benchmarking |
| [Testing](docs/engineering/testing.md) | Conformance, differential tests, Rust tests, CI, formatting, type checking |
| [Documentation](docs/engineering/documentation.md) | READMEs, public documentation, compatibility claims, contributor instructions |

## Rules that apply to all changes

- Keep LibJS as the only JavaScript engine and Tokio as the only host scheduler. Preserve Tuki's custom event loop and independent runtime instances.
- Keep engine types behind core internals and `tuki_core::values`. Do not add C++ engine bindings or expose private native operations to userland.
- Implement Web Standards first, then Node.js compatibility APIs, then Tuki-specific APIs. Compare Node compatibility behavior against Node itself.
- Use captured primordials for runtime JavaScript and TypeScript. Do not call mutable global or prototype methods directly, including in lazy modules.
- Validate user input. Never panic on recoverable errors or bypass thread-safety and lifetime restrictions.
- Preserve existing behavior and test new behavior. Measure performance changes rather than assuming improvements.
- Use pnpm for JavaScript tooling. Follow the existing formatting and run the relevant checks.
- Keep public documentation in `apps/website/content/docs`. Put maintainer instructions in these engineering guides, not in public documentation. Write plain technical English and do not make unverified claims.

Read any applicable directory-level `AGENTS.md` as well.
