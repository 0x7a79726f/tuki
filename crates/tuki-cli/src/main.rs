use std::{
    env,
    io::{self, Write},
    path::Path,
};

mod panic;

use clap::Parser;
use tuki_runtime::{ProcessConfig, error::TukiError};

#[derive(Parser, Debug)]
#[command(
    name = "tuki",
    version,
    about = "A lightweight JavaScript and TypeScript runtime",
    long_about = None
)]
struct Cli {
    /// Disable LibJS's optimizing JIT and execute using the interpreter
    #[arg(long)]
    jitless: bool,

    /// Path to the JavaScript or TypeScript module to execute
    #[arg(value_name = "FILE")]
    file: String,

    /// Arguments passed to the script as `process.argv.slice(2)`
    #[arg(
        value_name = "ARGS",
        trailing_var_arg = true,
        allow_hyphen_values = true
    )]
    args: Vec<String>,
}

/// Build `process` metadata from the host, as Node does for its own entrypoint.
fn process_config(cli: &Cli) -> ProcessConfig {
    let argv0 = env::args_os()
        .next()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    let exec_path = env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| argv0.clone());
    let script = std::path::absolute(Path::new(&cli.file))
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| cli.file.clone());

    let mut argv = Vec::with_capacity(cli.args.len() + 2);

    argv.push(exec_path.clone());
    argv.push(script);
    argv.extend(cli.args.iter().cloned());

    let env = env::vars_os()
        .map(|(name, value)| {
            (
                name.to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            )
        })
        .collect();

    ProcessConfig {
        argv,
        argv0,
        exec_argv: if cli.jitless {
            vec!["--jitless".into()]
        } else {
            Vec::new()
        },
        exec_path,
        env,
    }
}

/// Run the entrypoint and return its exit code. The runtime is dropped before the
/// caller exits, so retained JavaScript values are released first.
async fn run(cli: &Cli) -> i32 {
    let mut tuki = match tuki_runtime::builder().state(process_config(cli)).build() {
        Ok(tuki) => tuki,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match tuki.execute_main_module(&cli.file).await {
        Ok(()) => tuki.exit_code().unwrap_or(0),
        Err(TukiError::Exit(code)) => code,
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn main() {
    // Installed first so that panics during startup are reported too.
    panic::install();

    let cli = Cli::parse();
    if cli.jitless {
        // SAFETY: The CLI is still single-threaded, before Tokio or LibJS
        // starts any threads. LibJS reads this option during VM creation.
        unsafe { env::set_var("LIBJS_JIT", "off") };
    }

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();
    let code = match runtime {
        Ok(runtime) => runtime.block_on(run(&cli)),
        Err(err) => {
            eprintln!("Failed to start the async runtime: {err}");
            1
        }
    };

    // `process::exit` skips destructors, including the stdout buffer flush.
    let _ = io::stdout().flush();

    // Pending native work is abandoned here, matching `process.exit()` in Node.
    std::process::exit(code);
}
