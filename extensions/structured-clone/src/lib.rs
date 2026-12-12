//! The `structuredClone()` global from the HTML Standard.
//!
//! Serialization itself lives in `tuki_core::structured_data`, which other extensions can
//! reuse. This extension converts the arguments and defines the global.

mod ops;

use ops::structured_clone;
use tuki_core::extension;

extension! {
    name = "structured-clone",
    dependencies = ["webidl"],
    ops = [structured_clone],
    modules = {
        tuki {
            Private "structured-clone/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:structured-clone/bootstrap"],
}
