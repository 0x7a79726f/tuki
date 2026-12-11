//! An extension compiled with a renamed core dependency and no private core imports.

use engine::{
    extension, op,
    rquickjs::{self, Ctx, Function, Persistent},
    state::with_state,
};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

pub struct DropObserver(pub Arc<AtomicUsize>);

struct Counter {
    value: u32,
    observer: Arc<AtomicUsize>,
    retained: Option<Persistent<Function<'static>>>,
}

impl Drop for Counter {
    fn drop(&mut self) {
        self.observer.fetch_add(1, Ordering::SeqCst);
    }
}

fn initialize(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    with_state(ctx, |state| {
        let observer = state
            .get::<DropObserver>()
            .map(|value| value.0.clone())
            .unwrap_or_default();

        state.insert(Counter {
            value: 0,
            observer,
            retained: None,
        })?;

        Ok(())
    })
}

#[op]
fn double(value: u32) -> u32 {
    value.saturating_mul(2)
}

#[op]
async fn later(value: u32) -> Result<u32, String> {
    tokio::task::yield_now().await;

    value.checked_add(1).ok_or_else(|| "value overflow".into())
}

#[op]
async fn fail() -> Result<(), String> {
    Err("fixture native rejection".into())
}

#[op]
fn increment(ctx: Ctx<'_>) -> rquickjs::Result<u32> {
    with_state(&ctx, |state| {
        let mut counter = state.get_mut::<Counter>()?;
        counter.value = counter.value.saturating_add(1);

        Ok(counter.value)
    })
}

#[op]
fn remember<'js>(ctx: Ctx<'js>, callback: Function<'js>) -> rquickjs::Result<()> {
    with_state(&ctx, |state| {
        state.get_mut::<Counter>()?.retained = Some(Persistent::save(&ctx, callback));

        Ok(())
    })
}

#[op]
fn missing_state(ctx: Ctx<'_>) -> rquickjs::Result<()> {
    with_state(&ctx, |state| {
        state.get::<String>()?;

        Ok(())
    })
}

extension! {
    name = "probe",
    grants = ["consumer", "deferred"],
    ops = [double, later, fail, increment, remember, missing_state],
    modules = {
        tuki {
            Private "probe/private" => ts("private.ts") as "probe-private",
            Private "probe/bootstrap" => ts("bootstrap.ts"),
        }
        probe { "api" => ts("mod.ts") as "probe" }
    },
    bootstrap = ["tuki:probe/bootstrap"],
    state = initialize,
}

/// Modules that exercise `tuki:core/lazy`. The extension depends on `probe`, which grants it
/// access, and on `outsider`, which does not.
pub mod deferred {
    use engine::extension;

    extension! {
        name = "deferred",
        dependencies = ["probe", "outsider"],
        modules = {
            tuki {
                Private "deferred/loader" => ts("deferred/loader.ts"),
                Private "deferred/target" => ts("deferred/target.ts"),
                Private "deferred/failing" => ts("deferred/failing.ts"),
                Private "deferred/async-parent" => ts("deferred/async-parent.ts"),
                Private "deferred/async-child" => ts("deferred/async-child.ts"),
                Private "deferred/reentrant" => ts("deferred/reentrant.ts"),
                Private "deferred/cycle-a" => ts("deferred/cycle-a.ts"),
                Private "deferred/cycle-b" => ts("deferred/cycle-b.ts"),
                Private "deferred/cycle-c" => ts("deferred/cycle-c.ts"),
            }
            deferred {
                "api" => ts("deferred/api.ts"),
                "exposed" => ts("deferred/exposed.ts"),
            }
        },
    }
}

/// An extension that grants no private access.
pub mod outsider {
    use engine::extension;

    extension! {
        name = "outsider",
        modules = {
            tuki {
                Private "outsider/secret" => ts("outsider/secret.ts"),
            }
        },
    }
}
