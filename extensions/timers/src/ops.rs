use std::time::Duration;

use tuki_core::op;
use tuki_core::values::{Ctx, Function, Result};

use tuki_core::scheduling::{self, TaskId, TimerKind};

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

    scheduling::schedule_timer(ctx, callback, kind)
}

#[op]
pub fn refresh_timer<'js>(
    ctx: Ctx<'js>,
    id: TaskId,
    callback: Function<'js>,
    delay: u32,
    repeat: bool,
    referenced: bool,
) -> Result<()> {
    let delay = Duration::from_millis(u64::from(delay.max(1)));
    let kind = if repeat {
        TimerKind::Interval(delay)
    } else {
        TimerKind::Timeout(delay)
    };
    scheduling::refresh_timer(ctx, id, callback, kind, referenced)
}

#[op]
pub fn schedule_immediate<'js>(ctx: Ctx<'js>, callback: Function<'js>) -> Result<TaskId> {
    scheduling::schedule_timer(ctx, callback, TimerKind::Immediate)
}

#[op]
pub fn timer_start(ctx: Ctx<'_>, id: TaskId) -> Result<Option<f64>> {
    Ok(scheduling::timer_start(ctx, id)?.map(|start| start as f64))
}

#[op]
pub fn set_timer_start(ctx: Ctx<'_>, id: TaskId, start: f64) -> Result<()> {
    // Node stores any number. Only finite, non-negative values can move the deadline.
    if start.is_finite() && start >= 0.0 {
        scheduling::set_timer_start(ctx, id, start as u64)?;
    }

    Ok(())
}

#[op]
pub fn cancel_timer<'js>(ctx: Ctx<'js>, id: TaskId, immediate: bool) -> Result<()> {
    scheduling::cancel_timer(ctx, id, immediate)
}

#[op]
pub fn set_timer_referenced(ctx: Ctx<'_>, id: TaskId, referenced: bool) -> Result<()> {
    scheduling::set_timer_referenced(ctx, id, referenced)
}

#[op]
pub fn timer_has_ref(ctx: Ctx<'_>, id: TaskId) -> Result<bool> {
    scheduling::timer_has_ref(ctx, id)
}
