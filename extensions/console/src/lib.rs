use std::io::{self, BufRead, Write};
use tuki_core::{extension, op};
use tuki_core::values::Result;

#[op]
fn print(value: String, error: bool) {
    if error {
        eprintln!("{value}");
    } else {
        println!("{value}");
    }
}

#[op]
fn read_line(message: String) -> Result<Option<String>> {
    {
        let mut stdout = io::stdout().lock();
        stdout.write_all(message.as_bytes())?;
        stdout.flush()?;
    }

    let mut line = String::new();
    if io::stdin().lock().read_line(&mut line)? == 0 {
        return Ok(None);
    }

    if line.ends_with('\n') {
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
    }

    Ok(Some(line))
}

extension! {
    name = "console",
    dependencies = ["node"],
    ops = [print, read_line],
    modules = {
        tuki { Private "console/bootstrap" => ts("bootstrap.ts") }
        node { "console" => ts("console.ts") }
    },
    bootstrap = ["tuki:console/bootstrap"],
}
