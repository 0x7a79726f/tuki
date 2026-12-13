# tuki-test-extension

A workspace-only test fixture for the external extension contract. It imports `tuki-core` under the dependency name `engine` and uses only public core interfaces.

It exercises macro expansion with renamed dependencies, synchronous and asynchronous operations, native rejections, per-runtime state, persistent callbacks, teardown, private module grants and lazy built-in loading.

The descriptors and JavaScript modules are test inputs, not APIs shipped by the standard runtime. See [runtime extensions](../../apps/website/content/docs/extensions.mdx) and [runtime testing](../../apps/website/content/docs/runtime-testing.mdx).
