use tuki_core::rquickjs::{Ctx, Result, TypedArray};
use tuki_core::{op, rquickjs};

use tuki_core::bytes::{Bytes, with_bytes};

#[op]
pub fn read_file_sync(ctx: Ctx<'_>, path: String) -> Result<rquickjs::Value<'_>> {
    rquickjs::IntoJs::into_js(Bytes(std::fs::read(path)?), &ctx)
}

#[op]
pub fn write_file_sync(path: String, bytes: TypedArray<'_, u8>) -> Result<()> {
    // SAFETY: The private wrapper snapshots shared inputs. Only Rust filesystem
    // work runs while the rooted bytes are borrowed.
    unsafe { with_bytes(&bytes, |bytes| std::fs::write(path, bytes)) }??;

    Ok(())
}

#[op]
pub async fn read_file_async(path: String) -> std::result::Result<Bytes, String> {
    tokio::fs::read(path)
        .await
        .map(Bytes)
        .map_err(|err| err.to_string())
}

#[op]
pub async fn write_file_async(path: String, bytes: Bytes) -> std::result::Result<(), String> {
    tokio::fs::write(path, bytes.0)
        .await
        .map_err(|err| err.to_string())
}
