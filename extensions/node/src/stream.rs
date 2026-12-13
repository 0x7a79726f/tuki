//! Node streams bridge the independent WHATWG Streams extension and Node primitives.
use tuki_core::extension;

extension! {
    name = "node-stream",
    dependencies = ["node", "streams", "blob"],
    modules = {
        tuki {
            Private "node-stream/core" => ts("stream/core.ts"),
            Private "node-stream/utilities" => ts("stream/utilities.ts"),
        }
        node {
            "stream" => ts("stream/mod.ts"),
            "stream/promises" => ts("stream/promises.ts"),
            "stream/consumers" => ts("stream/consumers.ts"),
        }
    },
}
