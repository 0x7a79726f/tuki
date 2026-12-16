//! Shared native worker transport and the Web Worker API.
mod locks;
mod transport;
use locks::{locks_cancel, locks_enqueue, locks_query, locks_release, locks_status, locks_wait};
pub use transport::{WorkerContext, WorkerFactory, WorkerInitialState, WorkerLaunch, spawn_worker};
use transport::{
    worker_broadcast, worker_channel, worker_close, worker_heap_statistics, worker_info,
    worker_ref, worker_register_ports, worker_scope_close, worker_scope_port, worker_send,
    worker_spawn_web, worker_take, worker_terminate, worker_wait,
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
        worker_scope_close, worker_spawn_web, worker_heap_statistics, worker_register_ports,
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
