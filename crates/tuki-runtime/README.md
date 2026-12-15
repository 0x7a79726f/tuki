# tuki-runtime

Assembles the standard Tuki runtime from statically linked extensions. The builder returns the same `Tuki` type as [tuki-core](../tuki-core) and enables package resolution.

```rust
let mut runtime = tuki_runtime::builder().build()?;
runtime.execute_main_module("example.ts").await?;
```

Execute on the owning thread inside an active Tokio runtime.

## Cargo features

The default features are `standard` and `typescript`. The `standard` feature selects the Web, Node.js and Tuki API extensions, including workers, Node-API, WebAssembly, Fetch, HTTP, TCP, UDP and filesystem APIs. Web IDL and TLS are enabled through dependencies. The `typescript` feature enables runtime TypeScript transformation.

For a smaller build, disable default features and enable individual extension features. Cargo resolves their dependencies. For example, `fs` enables `node`, `encoding`, `url` and `blob`. The `encoding` feature also enables `webidl`. The `node-crypto` descriptor is installed only when both `node` and `crypto` are enabled.

Cargo features decide what is compiled into the runtime. For different API sets per instance, register descriptors using the core builder instead. Neither approach constitutes a security sandbox.

When Node compatibility is enabled, embedders can supply `ProcessConfig` through builder state. Arguments and environment variables are not inherited automatically.

See [runtime construction](../../apps/website/content/docs/extensions.mdx) and [process configuration](../../apps/website/content/docs/node-compat.mdx).
