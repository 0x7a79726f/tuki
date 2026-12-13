//! Monotonic performance clock and user timing interfaces.
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tuki_core::{
    extension, op, state,
    structured_data::{deserialize_with_transfer, serialize_with_transfer},
    values::{Ctx, Result, Value, Values},
};

struct Clock {
    monotonic: Instant,
    epoch_ms: f64,
}

fn initialize(ctx: Ctx<'_>) -> Result<()> {
    let monotonic = Instant::now();
    let epoch_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or_else(|error| -error.duration().as_secs_f64() * 1000.0);
    state::with_state(ctx, |state| {
        state.insert(Clock {
            monotonic,
            epoch_ms,
        })?;
        Ok(())
    })
}

#[op]
fn performance_now(ctx: Ctx<'_>) -> Result<f64> {
    state::with_state(ctx, |state| {
        Ok(state.get::<Clock>()?.monotonic.elapsed().as_secs_f64() * 1000.0)
    })
}

#[op]
fn performance_time_origin(ctx: Ctx<'_>) -> Result<f64> {
    state::with_state(ctx, |state| Ok(state.get::<Clock>()?.epoch_ms))
}

#[op]
fn clone_detail<'js>(ctx: Ctx<'js>, value: Value<'js>) -> Result<Value<'js>> {
    let serialized = serialize_with_transfer(&value, &Values::new(ctx))?;
    deserialize_with_transfer(serialized)
}

extension! {
    name = "performance",
    dependencies = ["events", "webidl"],
    state = initialize,
    ops = [performance_now, performance_time_origin, clone_detail],
    modules = {
        tuki {
            Private "performance/mod" => ts("performance.ts"),
            Private "performance/bootstrap" => ts("bootstrap.ts"),
        }
        node {
            "perf_hooks" => ts("perf_hooks.ts"),
        }
    },
    bootstrap = ["tuki:performance/bootstrap"],
}
