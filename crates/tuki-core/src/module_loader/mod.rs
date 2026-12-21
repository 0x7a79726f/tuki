pub mod analysis;
pub mod builtins;
pub(crate) mod commonjs;
pub(crate) mod evaluation;
pub(crate) mod hooks;
pub mod identity;
mod json;
#[cfg(feature = "typescript")]
mod jsx;
pub(crate) mod lazy;
pub mod loader;
pub mod registry;
pub mod resolver;
pub mod source;
pub mod source_map;
pub mod syntax;
pub mod synthetic;
pub mod webassembly;
