//! Host timer mechanisms used by JavaScript-facing timer extensions.

use rquickjs::{Ctx, Function};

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
