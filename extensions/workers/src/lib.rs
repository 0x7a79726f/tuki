//! Shared native worker transport and the Web Worker API.
mod transport;
mod locks;
use locks::{locks_enqueue, locks_wait, locks_cancel, locks_release, locks_status, locks_query};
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
        locks_enqueue, locks_wait, locks_cancel, locks_release, locks_status, locks_query,
    ],
    modules = {
        tuki {
            Private "workers/locks" => ts("locks.ts"),
            Private "workers/interfaces" => ts("interfaces.ts"),
            Private "workers/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:workers/bootstrap"],
}
