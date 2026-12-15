# tuki-core

The embeddable engine and host runtime. This crate uses LibJS through its Rust embedding API and does not depend on the standard runtime or any API extension.

## Responsibilities

- VM lifecycle, JavaScript evaluation, promise jobs and exception handling.
- Host scheduling, timers, native async operations and runtime liveness.
- Module resolution, ESM and CommonJS loading, source maps and optional TypeScript transformation.
- Extension registration, per-runtime native state, primordials and structured serialization.
- JavaScript value wrappers and persistent handles through `tuki_core::values`.

LibJS executes JavaScript. Tokio runs asynchronous host work. Tuki dispatches completions and runs microtask checkpoints on the owning VM thread.

## Embedding

```rust
use tuki_core::Tuki;

let mut runtime = Tuki::builder()
    .package_resolution(true)
    .build()?;

runtime.execute_main_module("example.js").await?;
```

Run this inside an active Tokio runtime on the thread that owns the VM. The minimal builder installs no standard API extensions. Use [tuki-runtime](../tuki-runtime) if you need those APIs. Package resolution is opt-in on the core builder and is not a filesystem sandbox.

The default `typescript` Cargo feature enables runtime TypeScript transformation. Disabling it does not remove build-time compilation of built-ins.

See [engine setup](../../apps/website/content/docs/libjs.mdx), [extensions](../../apps/website/content/docs/extensions.mdx), and [module loading](../../apps/website/content/docs/modules.mdx).
