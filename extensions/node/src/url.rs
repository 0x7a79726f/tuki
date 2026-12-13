//! Node's URL utilities are installed only when the Web URL extension is selected.

use tuki_core::extension;

extension! {
    name = "node-url",
    dependencies = ["url", "node"],
    grants = ["fs"],
    modules = {
        tuki {
            Private "node-url/bootstrap" => ts("url/bootstrap.ts"),
            Private "node-url/helpers" => ts("url/helpers.ts"),
            Private "node-url/errors" => ts("url/errors.ts"),
            Private "node-url/legacy" => ts("url/legacy.ts"),
        }
        node {
            "url" => ts("url/mod.ts"),
        }
    },
    bootstrap = ["tuki:node-url/bootstrap"],
}
