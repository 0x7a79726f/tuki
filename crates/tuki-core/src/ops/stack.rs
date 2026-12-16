use tuki_macros::op;

use crate::{
    module_loader::source_map::{self, SourceMapSupport, SourceMaps},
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

/// `[enabled, nodeModules, generatedCode]`.
#[op]
pub fn source_map_support(ctx: Ctx<'_>) -> Result<Vec<bool>> {
    let support = SourceMaps::support(ctx)?;

    Ok(vec![
        support.enabled,
        support.node_modules,
        support.generated_code,
    ])
}

#[op]
pub fn set_source_map_support(
    ctx: Ctx<'_>,
    enabled: bool,
    node_modules: bool,
    generated_code: bool,
) -> Result<()> {
    SourceMaps::set_support(
        ctx,
        SourceMapSupport {
            enabled,
            node_modules,
            generated_code,
        },
    )
}

/// The id of the map recorded for a module URL. It changes when the module is
/// compiled again.
#[op]
pub fn source_map_id(ctx: Ctx<'_>, url: String) -> Result<Option<u32>> {
    source_map::public_map_id(ctx, &url)
}

/// `[payloadJson, lineLengths]` of the map recorded for a module URL.
#[op]
pub fn source_map_payload<'js>(ctx: Ctx<'js>, url: String) -> Result<Value<'js>> {
    let Some((json, line_lengths)) = source_map::public_map_payload(ctx, &url)? else {
        return Ok(ctx.undefined());
    };
    let line_lengths = match line_lengths {
        Some(lengths) => {
            let values = lengths
                .into_iter()
                .map(|length| ctx.number(f64::from(length)));

            crate::values::Array::from_iter(ctx, values)?.as_value()
        }
        None => ctx.undefined(),
    };
    let result = crate::values::Array::from_iter(ctx, [ctx.string(&json), line_lengths])?;

    Ok(result.as_value())
}
