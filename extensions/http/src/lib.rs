//! HTTP/1.1 and HTTP/2 server transport. Hyper runs on Tokio, while JavaScript dispatches on the VM thread.
mod body;
mod client;
mod parser;
mod server;
use client::{h2_close, h2_connect, h2_ref, h2_request};
use parser::{parse_head, serialize_head, status_codes};

use server::{
    request_done, request_fail, request_headers, request_peer, request_status, server_bind,
    server_next, server_next_batch, server_pending, server_ref, server_respond, server_run,
    server_stop,
};
use tuki_core::extension;

extension! {
    name = "http",
    dependencies = ["fetch", "streams", "events", "url", "tls"],
    grants = ["node-http"],
    ops = [h2_connect, h2_request, h2_close, h2_ref, parse_head, serialize_head, status_codes, server_bind, server_run, server_next, server_next_batch, server_stop, server_ref, server_pending, request_done, request_status, request_headers, request_peer, server_respond, request_fail],
    modules = {
        tuki {
            Strict "http" => ts("mod.ts"),
        }
    },
}
