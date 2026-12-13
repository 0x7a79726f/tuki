//! Shared Web IDL conversions and interface helpers for Web API extensions.
//!
//! The extension has no native operations and no globals. Its private modules are
//! available to the extensions listed in `grants` that also declare a dependency on it.

use tuki_core::extension;

extension! {
    name = "webidl",
    grants = [
        "crypto",
        "encoding",
        "events",
        "structured-clone",
        "url",
        "streams",
        "encoding-streams",
        "blob",
        "blob-url",
        "fetch",
        "performance",
        "node",
        "workers",
    ],
    modules = {
        tuki {
            Private "webidl/interfaces" => ts("interfaces.ts"),
            Private "webidl/conversions" => ts("conversions.ts"),
            Private "webidl/mime" => ts("mime.ts"),
        }
    },
}
