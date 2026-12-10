//! Host scheduling mechanisms used by JavaScript-facing extensions.

use rquickjs::{Array, Ctx, Function};

use crate::runtime::event_loop::EventLoop;
pub use crate::runtime::event_loop::{TaskId, TimerKind};

pub fn schedule_timer<'js>(
    ctx: &Ctx<'js>,
    callback: Function<'js>,
    kind: TimerKind,
) -> rquickjs::Result<TaskId> {
    EventLoop::schedule_timer(ctx, callback, kind)
}

pub fn cancel_timer(ctx: &Ctx<'_>, id: TaskId, immediate: bool) -> rquickjs::Result<()> {
    EventLoop::cancel_timer(ctx, id, immediate)
}

/// Queue `callback` to run at the next checkpoint, before promise jobs. Ticks run in
/// FIFO order with `arguments` spread as parameters and `this` undefined. A tick queued
/// by another tick runs in the same checkpoint. A throwing tick stops the execution.
pub fn queue_tick<'js>(
    ctx: &Ctx<'js>,
    callback: Function<'js>,
    arguments: Option<Array<'js>>,
) -> rquickjs::Result<()> {
    EventLoop::queue_tick(ctx, callback, arguments)
}
