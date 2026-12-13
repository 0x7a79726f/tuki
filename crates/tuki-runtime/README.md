# tuki-runtime

Assembles the standard Tuki runtime from statically linked extensions. The builder returns the same `Tuki` type as [tuki-core](../tuki-core) and enables package resolution.

```rust
let mut runtime = tuki_runtime::builder().build()?;
runtime.execute_main_module("example.ts").await?;
```

Execute on the owning thread inside an active Tokio runtime.

## Cargo features

The default features are `standard` and `typescript`. The former selects console, crypto, encoding, events, structured cloning, timers, filesystem and Node compatibility. Web IDL is enabled transitively.

For a smaller build, disable default features and enable individual extension features. Cargo resolves their dependencies; for instance, `fs` enables `node` and `encoding`, and `encoding` enables `webidl`. The `node-crypto` descriptor is installed only when both `node` and `crypto` are enabled.

Cargo features decide what is compiled into the runtime. For different API sets per instance, register descriptors using the core builder instead. Neither approach constitutes a security sandbox.

When Node compatibility is enabled, embedders can supply `ProcessConfig` through builder state. Arguments and environment variables are not inherited automatically.

See [runtime construction](../../apps/website/content/docs/extensions.mdx) and [process configuration](../../apps/website/content/docs/node-compat.mdx).
