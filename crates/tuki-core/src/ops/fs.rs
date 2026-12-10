use rquickjs::{Ctx, Exception, Result};
use tuki_macros::op;

use crate::encoding::Encoding;

#[op]
pub fn read_file_sync<'js>(ctx: Ctx<'js>, path: String, encoding: String) -> Result<String> {
    let encoding = Encoding::parse(&encoding)
        .ok_or_else(|| Exception::throw_type(&ctx, &format!("Unknown encoding: {}", encoding)))?;

    let bytes = std::fs::read(&path)?;

    Ok(encoding.decode(&bytes))
}

#[op]
pub fn write_file_sync<'js>(
    ctx: Ctx<'js>,
    path: String,
    content: String,
    encoding: String,
) -> Result<()> {
    let encoding = Encoding::parse(&encoding)
        .ok_or_else(|| Exception::throw_type(&ctx, &format!("Unknown encoding: {}", encoding)))?;

    let bytes = encoding
        .encode(&content)
        .map_err(|err| Exception::throw_type(&ctx, &err))?;

    std::fs::write(&path, bytes)?;

    Ok(())
}

#[op]
pub async fn read_file_async(
    path: String,
    encoding: String,
) -> std::result::Result<String, String> {
    let encoding =
        Encoding::parse(&encoding).ok_or_else(|| format!("Unknown encoding: {encoding}"))?;

    let bytes = tokio::fs::read(path).await.map_err(|err| err.to_string())?;

    Ok(encoding.decode(&bytes))
}

#[op]
pub async fn write_file_async(
    path: String,
    content: String,
    encoding: String,
) -> std::result::Result<(), String> {
    let encoding =
        Encoding::parse(&encoding).ok_or_else(|| format!("Unknown encoding: {encoding}"))?;

    let bytes = encoding.encode(&content)?;

    tokio::fs::write(path, bytes)
        .await
        .map_err(|err| err.to_string())?;

    Ok(())
}
