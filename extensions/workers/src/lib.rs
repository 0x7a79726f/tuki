//! Shared native worker transport and the Web Worker API.
mod transport;
pub use transport::{WorkerContext, WorkerFactory, WorkerInitialState, WorkerLaunch, spawn_worker};
use transport::{
    worker_info, worker_send, worker_wait, worker_take, worker_ref, worker_close,
    worker_terminate, worker_channel, worker_broadcast, worker_scope_port,
    worker_scope_close, worker_spawn_web,
};
use tuki_core::extension;

extension! {
    name = "workers",
    dependencies = ["events", "webidl"],
    grants = ["node"],
    state = transport::install,
    ops = [
        worker_info, worker_send, worker_wait, worker_take, worker_ref, worker_close,
        worker_terminate, worker_channel, worker_broadcast, worker_scope_port,
        worker_scope_close, worker_spawn_web,
    ],
    modules = {
        tuki {
            Private "workers/interfaces" => ts("interfaces.ts"),
            Private "workers/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:workers/bootstrap"],
}
