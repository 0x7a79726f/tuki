//! Node streams bridge the independent WHATWG Streams extension and Node primitives.
use crate::repl::{repl_import, repl_prepare};
use tuki_core::extension;

mod child_process;
mod ipc;
use ipc::{
    ipc_child, ipc_close, ipc_deserialize, ipc_listen, ipc_read, ipc_ref, ipc_send, ipc_serialize,
};
mod stdio;
use child_process::{
    child_close_pipe, child_kill, child_read, child_ref, child_spawn, child_spawn_sync, child_write,
};
mod tty;
use stdio::{stdio_cancel, stdio_is_terminal, stdio_read, stdio_ref, stdio_write};
use tty::{tty_isatty, tty_raw_mode, tty_size, tty_watch_size};

extension! {
    name = "node-stream",
    dependencies = ["node", "streams", "blob", "events", "encoding", "encoding-streams"],
    grants = ["node-net", "node-http", "fs"],
    state = tty::initialize,
    ops = [repl_import, repl_prepare, ipc_listen, ipc_child, ipc_read, ipc_send, ipc_close, ipc_ref, ipc_serialize, ipc_deserialize, child_spawn, child_spawn_sync, child_read, child_write, child_close_pipe, child_kill, child_ref, stdio_is_terminal, stdio_write, stdio_read, stdio_ref, stdio_cancel, tty_isatty, tty_size, tty_raw_mode, tty_watch_size],
    modules = {
        tuki {
            Private "node-stream/cluster-shared" => ts("cluster/shared.ts"),
            Private "node-stream/cluster-worker" => ts("cluster/worker_state.ts"),
            Private "node-stream/ipc" => ts("child_process/ipc.ts"),
            Private "node-stream/core" => ts("stream/core.ts"),
            Private "node-stream/stdio" => ts("process/stdio.ts"),
            Private "node-stream/bootstrap" => ts("process/stdio_bootstrap.ts"),
            Private "node-stream/utilities" => ts("stream/utilities.ts"),
            Private "node-stream/readline" => ts("readline/core.ts"),
            Private "node-stream/compression" => ts("stream/compression.ts"),
            Private "node-stream/web-adapters" => ts("stream/web_adapters.ts"),
        }
        node {
            "cluster" => ts("cluster/mod.ts"),
            "child_process" => ts("child_process/mod.ts"),
            "tty" => ts("tty/mod.ts"),
            "readline" => ts("readline/mod.ts"),
            "repl" => ts("repl/mod.ts"),
            "readline/promises" => ts("readline/promises.ts"),
            "stream" => ts("stream/mod.ts"),
            "stream/promises" => ts("stream/promises.ts"),
            "stream/consumers" => ts("stream/consumers.ts"),
            "stream/web" => ts("stream/web.ts"),
            "_stream_duplex" => ts("legacy/stream_duplex.ts"),
            "_stream_passthrough" => ts("legacy/stream_passthrough.ts"),
            "_stream_readable" => ts("legacy/stream_readable.ts"),
            "_stream_transform" => ts("legacy/stream_transform.ts"),
            "_stream_writable" => ts("legacy/stream_writable.ts"),
            "_stream_wrap" => ts("legacy/stream_wrap.ts"),
        }
    },
    bootstrap = ["tuki:node-stream/bootstrap"],
}
