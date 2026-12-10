use std::process::ExitCode;

use clap::Parser;
use tuki_core::runtime::tuki::Tuki;

#[derive(Parser, Debug)]
#[command(
    name = "tuki",
    version,
    about = "A lightweight JavaScript and TypeScript runtime",
    long_about = None
)]
struct Cli {
    /// Path to the JavaScript or TypeScript module to execute
    #[arg(value_name = "FILE")]
    file: String,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let cli = Cli::parse();

    let mut tuki = match Tuki::new() {
        Ok(tuki) => tuki,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    match tuki.execute_main_module(&cli.file).await {
        Ok(_) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("{err}");
            ExitCode::FAILURE
        }
    }
}
