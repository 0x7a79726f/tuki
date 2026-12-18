use std::time::{Duration, Instant};

use tuki_core::{
    op,
    scheduling::{self, TaskId, TimerKind},
    state,
    values::{Ctx, Function, Result},
};

/// The time origin of `Event.timeStamp`.
struct TimeOrigin(Instant);

pub(crate) fn initialize(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(TimeOrigin(Instant::now()))?;

        Ok(())
    })
}

/// Milliseconds since the runtime started, coarsened to 100 microseconds as the High
/// Resolution Time specification requires for contexts that are not cross-origin isolated.
#[op]
pub fn event_time_stamp(ctx: Ctx<'_>) -> Result<f64> {
    let elapsed = state::with_state(ctx, |state| Ok(state.get::<TimeOrigin>()?.0.elapsed()))?;
    let steps = elapsed.as_micros() / 100;

    Ok(steps as f64 / 10.0)
}

/// Call `callback` after `delay` milliseconds without keeping the runtime alive.
#[op]
pub fn schedule_unreferenced_timeout<'js>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    delay: u32,
) -> Result<TaskId> {
    let delay = Duration::from_millis(u64::from(delay.max(1)));
    let id = scheduling::schedule_timer(ctx, callback, TimerKind::Timeout(delay))?;

    scheduling::set_timer_referenced(ctx, id, false)?;

    Ok(id)
}

/// Call `callback` after `delay` milliseconds while keeping the runtime alive.
#[op]
pub fn schedule_timeout<'js>(ctx: Ctx<'js>, callback: Function<'js>, delay: u64) -> Result<TaskId> {
    scheduling::schedule_timer(
        ctx,
        callback,
        TimerKind::Timeout(Duration::from_millis(delay.max(1))),
    )
}

/// Cancel a timeout created by `schedule_timeout`.
#[op]
pub fn cancel_timeout(ctx: Ctx<'_>, id: TaskId) -> Result<()> {
    scheduling::cancel_timer(ctx, id, false)
}
