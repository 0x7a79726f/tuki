use rquickjs::{Coerced, Ctx, Exception, Result};
use tuki_macros::op;

use crate::encoding::Encoding;

#[op]
pub fn read_file_sync<'js>(
    ctx: Ctx<'js>,
    path: Coerced<String>,
    encoding: Coerced<String>,
) -> Result<String> {
    let encoding = Encoding::parse(&encoding.0)
        .ok_or_else(|| Exception::throw_type(&ctx, &format!("Unknown encoding: {}", encoding.0)))?;

    let bytes = std::fs::read(&path.0)?;

    Ok(encoding.decode(&bytes))
}

#[op]
pub fn write_file_sync<'js>(
    ctx: Ctx<'js>,
    path: Coerced<String>,
    content: Coerced<String>,
    encoding: Coerced<String>,
) -> Result<()> {
    let encoding = Encoding::parse(&encoding.0)
        .ok_or_else(|| Exception::throw_type(&ctx, &format!("Unknown encoding: {}", encoding.0)))?;

    let bytes = encoding
        .encode(&content.0)
        .map_err(|err| Exception::throw_type(&ctx, &err))?;

    std::fs::write(&path.0, bytes)?;

    Ok(())
}
