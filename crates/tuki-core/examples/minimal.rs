//! Minimal embedding harness used for startup measurements.

use std::process::ExitCode;
use tuki_core::Tuki;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let Some(path) = std::env::args().nth(1) else {
        eprintln!("Expected a module path");
        return ExitCode::FAILURE;
    };
    let result = match Tuki::builder().build() {
        Ok(mut runtime) => runtime.execute_main_module(&path).await,
        Err(error) => Err(error),
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
