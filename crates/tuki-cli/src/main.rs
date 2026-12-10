use clap::Parser;
use tuki_core::Tuki;

#[derive(Parser, Debug)]
#[command(version, about, long_about = None)]
struct Cli {
    #[arg(value_name = "file", help = "Path to the JavaScript file to execute")]
    file: String,
}

fn main() {
    let cli = Cli::parse();

    let tuki = Tuki::new().unwrap();
    let code = std::fs::read_to_string(cli.file).expect("Failed to read the file");
    tuki.execute_main(&code).unwrap();
}
