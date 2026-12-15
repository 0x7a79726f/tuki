# tuki-macros

Procedural macros for connecting Rust operations and built-in modules to Tuki. They are re-exported by [tuki-core](../tuki-core); extensions normally import them from there.

| Macro                  | Purpose                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- |
| `#[op]`                | Generates the JavaScript binding for a synchronous or asynchronous Rust function. |
| `#[op(fast)]`          | Generates a typed fast path for supported primitive-only operations.              |
| `generate_ops_module!` | Groups native operations into a synthetic module.                                 |
| `builtin_modules!`     | Declares built-in module sources, namespaces, visibility and aliases.             |
| `extension!`           | Generates an extension descriptor and its `init()` function.                      |

```rust
use tuki_core::{extension, op};

#[op]
fn double(value: u32) -> u32 {
    value.saturating_mul(2)
}

extension! {
    name = "example",
    ops = [double],
}
```

Native operations belong to the extension's private ops module. Asynchronous operations take owned arguments and return owned results; context-bound JavaScript values must stay on the VM thread.

The generated code supports renamed core dependencies. The [external extension fixture](../../tests/extension-fixture) exercises this contract.

See [extension authoring](../../apps/website/content/docs/extensions.mdx) for registration, native state and module access rules.
