extern crate self as tuki_core;

// These crates provide symbols that LibJS links against without naming them in Rust.
use libgc_rust as _;
use libtextcodec_rust as _;
use libunicode_rust as _;

pub use tuki_macros::{builtin_modules, extension, generate_ops_module, op};

pub mod bytes;
pub mod dns_cache;
pub mod engine;
pub mod error;
pub mod extension;
pub mod module_loader;
// Experimental native addon support, not a complete Node-API implementation.
#[cfg_attr(not(unix), allow(dead_code))]
mod napi;
pub mod ops;
pub mod realms;
pub mod runtime;
pub mod scheduling;
pub mod state;
pub mod structured_data;
pub mod termination;
pub mod types;
pub mod values;
pub mod version;

pub use runtime::tuki::{RuntimeBuilder, Tuki};
