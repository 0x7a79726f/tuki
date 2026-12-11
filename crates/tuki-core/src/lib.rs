extern crate self as tuki_core;

pub use rquickjs;
pub use tuki_macros::{builtin_modules, extension, generate_ops_module, op};

pub mod bytes;
pub mod engine;
pub mod error;
pub mod extension;
pub mod module_loader;
pub mod ops;
pub mod runtime;
pub mod scheduling;
pub mod state;
pub mod termination;
pub mod types;
pub mod version;

pub use runtime::tuki::{RuntimeBuilder, Tuki};
