//! The assets of a single executable application, built by `tuki compile`.

use tuki_core::{
    op,
    values::{ArrayBuffer, Ctx, Result},
};

#[op]
pub fn sea_is_sea(ctx: Ctx<'_>) -> Result<bool> {
    Ok(tuki_core::vfs::current(ctx)?.is_some())
}

/// A copy of the asset `key` that JavaScript owns, or `None` when there is no such
/// asset. The embedded bytes are mapped read-only, so they are never exposed directly.
#[op]
pub fn sea_asset<'js>(ctx: Ctx<'js>, key: String) -> Result<Option<ArrayBuffer<'js>>> {
    let Some(vfs) = tuki_core::vfs::current(ctx)? else {
        return Ok(None);
    };

    vfs.asset(&key)
        .map(|bytes| ArrayBuffer::new(ctx, bytes))
        .transpose()
}

#[op]
pub fn sea_asset_keys(ctx: Ctx<'_>) -> Result<Vec<String>> {
    Ok(tuki_core::vfs::current(ctx)?
        .map(|vfs| vfs.asset_keys().map(str::to_owned).collect())
        .unwrap_or_default())
}
