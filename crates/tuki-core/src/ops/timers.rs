use std::time::Duration;

use rquickjs::{Ctx, Function, Result};
use tuki_macros::op;

use crate::runtime::event_loop::{EventLoop, TaskId, TimerKind};

#[op]
pub fn schedule_timer<'js>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    delay: u32,
    repeat: bool,
) -> Result<TaskId> {
    let delay = Duration::from_millis(delay.max(1) as u64);

    let kind = if repeat {
        TimerKind::Interval(delay)
    } else {
        TimerKind::Timeout(delay)
    };

    EventLoop::schedule_timer(&ctx, callback, kind)
}

#[op]
pub fn schedule_immediate<'js>(ctx: Ctx<'js>, callback: Function<'js>) -> Result<TaskId> {
    EventLoop::schedule_timer(&ctx, callback, TimerKind::Immediate)
}

#[op]
pub fn cancel_timer<'js>(ctx: Ctx<'js>, id: TaskId, immediate: bool) -> Result<()> {
    EventLoop::cancel_timer(&ctx, id, immediate)
}
