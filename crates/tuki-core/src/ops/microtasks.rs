use tuki_macros::op;

use crate::{
    runtime::event_loop::EventLoop,
    values::{Ctx, Function, Result},
};

#[op]
pub fn enqueue_microtask(ctx: Ctx<'_>, callback: Function<'_>) -> Result<()> {
    EventLoop::enqueue_microtask(ctx, callback)
}
