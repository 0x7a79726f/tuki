use tuki_macros::op;

use crate::{
    module_loader::source_map,
    values::{Ctx, Object, Result, Value},
};

/// The unmapped frames saved for an error, or `undefined` without error data.
#[op]
pub fn stack_frames<'js>(ctx: Ctx<'js>, error: Value<'js>) -> Result<Value<'js>> {
    source_map::error_frames(ctx, error)
}

/// Capture the current stack for `Error.captureStackTrace`, keeping at most `limit` frames.
#[op]
pub fn capture_stack_frames<'js>(
    ctx: Ctx<'js>,
    constructor: Value<'js>,
    limit: f64,
) -> Result<Object<'js>> {
    // Like V8, a negative or NaN limit keeps no frames.
    let limit = if limit > 0.0 { limit as usize } else { 0 };

    source_map::capture_frames(ctx, constructor, limit)
}

#[op]
pub fn map_stack_frames<'js>(ctx: Ctx<'js>, frames: Object<'js>) -> Result<Object<'js>> {
    source_map::map_frames(ctx, frames)
}
