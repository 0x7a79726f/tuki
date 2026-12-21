//! One Ada library for URL parsing and URLPattern, with LibRegex matching.

mod file;
#[cfg(feature = "patterns")]
mod pattern;

pub use ada_url::{Idna, Url, UrlSearchParams};
pub use file::{encode_path_segment, file_path, file_url};
#[cfg(feature = "patterns")]
pub use pattern::{ComponentMatch, Input, Pattern, PatternError};
