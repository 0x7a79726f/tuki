//! `URL.createObjectURL()` and `URL.revokeObjectURL()`.
//!
//! The File API adds them to the URL interface. They are a separate extension, `blob-url`,
//! so that neither the `blob` nor the `url` extension depends on the other. The standard
//! runtime installs it when both are enabled.

use tuki_core::extension;

extension! {
    name = "blob-url",
    dependencies = ["webidl", "blob", "url"],
    modules = {
        tuki {
            Private "blob-url/bootstrap" => ts("url.ts"),
        }
    },
    bootstrap = ["tuki:blob-url/bootstrap"],
}
