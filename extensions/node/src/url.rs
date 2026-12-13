//! Node's URL utilities are installed only when the Web URL extension is selected.

use tuki_core::extension;

extension! {
    name = "node-url",
    dependencies = ["url", "node"],
    grants = ["fs"],
    modules = {
        tuki {
            Private "node-url/bootstrap" => ts("url_bootstrap.ts"),
            Private "node-url/helpers" => ts("url_helpers.ts"),
            Private "node-url/errors" => ts("url_errors.ts"),
            Private "node-url/legacy" => ts("url_legacy.ts"),
        }
        node {
            "url" => ts("url.ts"),
        }
    },
    bootstrap = ["tuki:node-url/bootstrap"],
}
