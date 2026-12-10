use rquickjs::{Ctx, Function, Result};
use tuki_macros::op;

use crate::runtime::event_loop::{EventLoop, TaskId};

#[op]
pub fn schedule_timer<'js>(ctx: Ctx<'js>, callback: Function<'js>, delay: u32) -> Result<TaskId> {
    EventLoop::schedule_timer(&ctx, callback, delay)
}

#[op]
pub fn cancel_timer<'js>(ctx: Ctx<'js>, id: TaskId) -> Result<()> {
    EventLoop::cancel_timer(&ctx, id)
}
