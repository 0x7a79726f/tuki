use crate::ProcessConfig;
use tuki_core::{
    op, state, structured_data,
    values::{Ctx, Object, Result, Value},
};
use tuki_workers::{WorkerLaunch, spawn_worker};

/// markAsUncloneable(): structured cloning rejects the object, like a platform object.
#[op]
pub fn worker_mark_uncloneable(object: Object<'_>) -> Result<()> {
    structured_data::mark_uncloneable(object)
}

#[op]
pub fn worker_spawn<'js>(
    ctx: Ctx<'js>,
    entry: String,
    eval: bool,
    name: String,
    data: Value<'js>,
    argv: Vec<String>,
) -> Result<Vec<u32>> {
    let mut config = state::with_state(ctx, |state| {
        Ok(state
            .get::<ProcessConfig>()
            .map(|config| config.clone())
            .unwrap_or_default())
    })?;
    config.argv = std::iter::once(config.exec_path.clone())
        .chain(std::iter::once(if eval {
            "[worker eval]".into()
        } else {
            entry.clone()
        }))
        .chain(argv)
        .collect();
    spawn_worker(
        ctx,
        WorkerLaunch {
            entry,
            eval,
            name,
            web: false,
            classic: false,
        },
        data,
        Some(Box::new(config)),
    )
}
