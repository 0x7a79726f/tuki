use crate::ProcessConfig;
use tuki_core::{
    op, state,
    values::{Ctx, Result, Value},
};
use tuki_workers::{WorkerLaunch, spawn_worker};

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
