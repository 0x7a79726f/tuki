//! Node streams bridge the independent WHATWG Streams extension and Node primitives.
use tuki_core::extension;

mod stdio;
use stdio::{stdio_is_terminal, stdio_read, stdio_read_cancel, stdio_read_ref, stdio_write};

extension! {
    name = "node-stream",
    dependencies = ["node", "streams", "blob"],
    ops = [stdio_is_terminal, stdio_write, stdio_read, stdio_read_ref, stdio_read_cancel],
    modules = {
        tuki {
            Private "node-stream/core" => ts("stream/core.ts"),
            Private "node-stream/stdio" => ts("process/stdio.ts"),
            Private "node-stream/bootstrap" => ts("process/stdio_bootstrap.ts"),
            Private "node-stream/utilities" => ts("stream/utilities.ts"),
        }
        node {
            "stream" => ts("stream/mod.ts"),
            "stream/promises" => ts("stream/promises.ts"),
            "stream/consumers" => ts("stream/consumers.ts"),
        }
    },
    bootstrap = ["tuki:node-stream/bootstrap"],
}
