use crate::encoding::Encoding;
use rquickjs::{Coerced, Ctx, Exception, Result};
use tuki_macros::{generate_ops_module, op};

#[op]
fn print(value: Coerced<String>, error: bool) {
    if error {
        eprintln!("{}", value.0);
    } else {
        println!("{}", value.0);
    }
}
#[op]
fn read_file_sync<'js>(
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
fn write_file_sync<'js>(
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

generate_ops_module!(
    ops = [print, read_file_sync, write_file_sync],
    name = CoreOps,
);
