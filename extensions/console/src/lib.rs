use tuki_core::{extension, op};

#[op]
fn print(value: String, error: bool) {
    if error {
        eprintln!("{value}");
    } else {
        println!("{value}");
    }
}

extension! {
    name = "console",
    dependencies = ["node"],
    ops = [print],
    modules = {
        tuki { Private "console/bootstrap" => ts("bootstrap.ts") }
        node { "console" => ts("console.ts") }
    },
    bootstrap = ["tuki:console/bootstrap"],
}
