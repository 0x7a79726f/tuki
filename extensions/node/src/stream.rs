//! Node streams bridge the independent WHATWG Streams extension and Node primitives.
use tuki_core::extension;

mod stdio;
mod tty;
use stdio::{stdio_is_terminal, stdio_read, stdio_read_cancel, stdio_read_ref, stdio_write};
use tty::{tty_isatty, tty_raw_mode, tty_size, tty_watch_size};

extension! {
    name = "node-stream",
    dependencies = ["node", "streams", "blob"],
    state = tty::initialize,
    ops = [stdio_is_terminal, stdio_write, stdio_read, stdio_read_ref, stdio_read_cancel, tty_isatty, tty_size, tty_raw_mode, tty_watch_size],
    modules = {
        tuki {
            Private "node-stream/core" => ts("stream/core.ts"),
            Private "node-stream/stdio" => ts("process/stdio.ts"),
            Private "node-stream/bootstrap" => ts("process/stdio_bootstrap.ts"),
            Private "node-stream/utilities" => ts("stream/utilities.ts"),
        }
        node {
            "tty" => ts("tty/mod.ts"),
            "stream" => ts("stream/mod.ts"),
            "stream/promises" => ts("stream/promises.ts"),
            "stream/consumers" => ts("stream/consumers.ts"),
        }
    },
    bootstrap = ["tuki:node-stream/bootstrap"],
}
