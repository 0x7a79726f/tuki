# Native URL support

This internal crate supplies one Ada library to the module loader and the Web URL
extension. The official `ada-url` Rust bindings provide URLs, search parameters and
IDNA. Their `bundled` feature is disabled because this crate compiles the same
upstream sources with optional URLPattern support.

The `patterns` feature enables Ada's C++ URLPattern templates with Ladybird's pinned
LibRegex Rust implementation as the ECMAScript provider. It does not initialize a
JavaScript engine. Core builds disable this crate's pattern feature. The extension
owns JavaScript wrappers, conversions and native object collection. This crate owns
only native allocations.

## Updating Ada

Keep the exact `ada-url` version and `vendor/manifest.json` revision aligned. Copy
`ada.h`, `ada.cpp`, `ada_c.h` and `LICENSE-MIT` unchanged from that official Rust
release, and update their SHA-256 hashes. The build verifies each hash offline.
Rerun both pinned URL WPT snapshots, Node URL tests, native lifetime tests and the
release comparison documented in [URL measurements](../../apps/website/content/docs/benchmarks/url.mdx).

## Bridge ownership

Rust owns an opaque Ada pattern pointer. Ada owns shared references to boxed Rust
regex objects and invokes the Rust deleter when the last reference dies, including
after partial construction failures. No callback retains borrowed input, capture
storage, VM state or a JavaScript value. Pattern owners stay on their calling thread.

Ada's provider returns booleans or optional captures. A scoped thread-local pointer
to the current call's error slot preserves regex execution failures across this
interface. Nested calls restore the previous slot. Rust callbacks catch panics and
the C ABI catches C++ exceptions. Execution limits and native failures propagate as
errors instead of becoming nonmatches. No `std::regex` provider is enabled.

File helpers convert OS paths separately from URL identities. Core validates module
file URLs and resolves OS symlinks before URL dot-segment normalization. Node's file
URL argument validation and explicit POSIX/Windows overrides remain in `node-url`.
