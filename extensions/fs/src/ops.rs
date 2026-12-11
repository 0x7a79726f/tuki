use tuki_core::op;
use tuki_core::values::{Ctx, IntoJs, Result, Uint8Array, Value};

use tuki_core::bytes::{Bytes, with_bytes};

#[op]
pub fn read_file_sync(ctx: Ctx<'_>, path: String) -> Result<Value<'_>> {
    Bytes(std::fs::read(path)?).into_js(ctx)
}

#[op]
pub fn write_file_sync(path: String, bytes: Uint8Array<'_>) -> Result<()> {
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
