//! HTTP/1.1 server transport. Hyper runs on Tokio, while JavaScript dispatches on the VM thread.
mod body;
mod server;

use server::{
    request_done, request_fail, server_bind, server_next, server_pending, server_ref,
    server_respond, server_run, server_stop,
};
use tuki_core::extension;

extension! {
    name = "http",
    dependencies = ["fetch", "streams", "events", "url", "tls"],
    ops = [server_bind, server_run, server_next, server_stop, server_ref, server_pending, request_done, server_respond, request_fail],
    modules = {
        tuki {
            Strict "http" => ts("mod.ts"),
        }
    },
}
