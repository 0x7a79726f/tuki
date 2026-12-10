use rquickjs::{Coerced, Result};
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
fn read_file_sync(path: Coerced<String>) -> Result<String> {
    let content = std::fs::read_to_string(&path.0)?;
    Ok(content)
}

#[op]
fn write_file_sync(path: Coerced<String>, content: Coerced<String>) -> Result<()> {
    std::fs::write(&path.0, &content.0)?;
    Ok(())
}

generate_ops_module!(
    ops = [print, read_file_sync, write_file_sync],
    name = CoreOps,
);
