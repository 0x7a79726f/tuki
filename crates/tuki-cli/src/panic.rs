//! Panic diagnostics for the standalone CLI.
//!
//! A panic in Tuki is an internal bug, never a JavaScript error. The hook replaces Rust's
//! default message with a report that asks the user to file an issue. It prints only
//! build metadata and the panic itself, never arguments, environment variables, source,
//! or runtime state. Embedders keep their own hooks because only the CLI installs this.

use std::{
    any::Any,
    backtrace::Backtrace,
    fmt::Display,
    io::{self, Write},
    panic::{Location, PanicHookInfo},
};

pub const ISSUE_URL: &str = "https://github.com/tukijs/tuki/issues/new";
/// Rust's exit code for a panicking main thread.
pub const EXIT_CODE: i32 = 101;

/// The details printed for one panic.
pub struct Report<'a> {
    pub version: &'a str,
    pub commit: Option<&'a str>,
    pub os: &'a str,
    pub arch: &'a str,
    pub thread: &'a str,
    pub message: &'a str,
    pub location: Option<&'a Location<'a>>,
    pub backtrace: &'a dyn Display,
    pub engine: &'a str,
    pub engine_version: &'a str,
    pub typescript: bool,
    pub debug: bool,
    pub dependencies: &'a [(&'a str, Option<&'a str>)],
}

/// Install the hook. It writes the report to stderr and exits, so a panic on a worker
/// thread cannot be turned into an ordinary error while the process keeps running.
pub fn install() {
    std::panic::set_hook(Box::new(|info| {
        report(info);

        std::process::exit(EXIT_CODE);
    }));
}

fn report(info: &PanicHookInfo<'_>) {
    let backtrace = Backtrace::force_capture();
    let thread = std::thread::current();
    let report = Report {
        version: tuki_runtime::version::version(),
        commit: tuki_runtime::version::commit_hash(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        thread: thread.name().unwrap_or("<unnamed>"),
        message: payload_message(info.payload()),
        location: info.location(),
        backtrace: &backtrace,
        engine: tuki_runtime::engine::ENGINE_NAME,
        engine_version: tuki_runtime::engine::version(),
        typescript: tuki_runtime::version::typescript_enabled(),
        debug: tuki_runtime::version::debug_build(),
        dependencies: tuki_runtime::version::dependency_versions(),
    };
    let mut stderr = io::stderr().lock();

    // Write errors are ignored because the hook must not panic again.
    let _ = write_report(&mut stderr, &report);
    let _ = stderr.flush();
}

fn payload_message(payload: &(dyn Any + Send)) -> &str {
    if let Some(message) = payload.downcast_ref::<&str>() {
        message
    } else if let Some(message) = payload.downcast_ref::<String>() {
        message
    } else {
        "Box<dyn Any>"
    }
}

pub fn write_report(output: &mut dyn Write, report: &Report<'_>) -> io::Result<()> {
    writeln!(output)?;
    writeln!(
        output,
        "Tuki has panicked. This is a bug in Tuki, not in your program."
    )?;
    writeln!(output, "Please report it at {ISSUE_URL}")?;
    writeln!(
        output,
        "Include the steps to reproduce it and the details below. \
         Remove anything private before posting."
    )?;
    writeln!(output)?;
    writeln!(output, "Version: {}", report.version)?;
    writeln!(output, "Commit: {}", report.commit.unwrap_or("unknown"))?;
    writeln!(output, "Platform: {} {}", report.os, report.arch)?;
    writeln!(output, "Engine: {}", report.engine)?;
    writeln!(output, "Engine revision: {}", report.engine_version)?;
    writeln!(
        output,
        "Build: {}",
        if report.debug { "debug" } else { "release" }
    )?;
    writeln!(
        output,
        "TypeScript: {}",
        if report.typescript {
            "enabled"
        } else {
            "disabled"
        }
    )?;

    writeln!(output, "Thread: {}", report.thread)?;
    writeln!(output, "Message: {}", report.message)?;

    match report.location {
        Some(location) => writeln!(
            output,
            "Location: {}:{}:{}",
            location.file(),
            location.line(),
            location.column()
        )?,
        None => writeln!(output, "Location: unknown")?,
    }

    writeln!(output)?;
    writeln!(output, "Dependencies:")?;

    for (name, version) in report.dependencies {
        if let Some(version) = version {
            writeln!(output, "  {name}: {version}")?;
        }
    }
    writeln!(output)?;
    writeln!(output, "Backtrace:")?;
    writeln!(output, "{}", report.backtrace)?;

    Ok(())
}
