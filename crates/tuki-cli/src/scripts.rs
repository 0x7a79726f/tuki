//! Package script execution. This is a shell command runner, not a package manager.
use std::{env, fs, io, path::PathBuf, process::Command};

fn package_directory() -> io::Result<PathBuf> {
    let cwd = env::current_dir()?;
    for directory in cwd.ancestors() {
        if directory.join("package.json").is_file() {
            return Ok(directory.to_owned());
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "No package.json found",
    ))
}

#[cfg(not(windows))]
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(windows)]
fn shell_quote(value: &str) -> io::Result<String> {
    // cmd.exe expands percent variables and treats several characters as syntax even
    // within quotes. Reject ambiguous arguments rather than injecting shell syntax.
    if value.contains(['%', '!', '"', '\r', '\n', '\0']) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsupported character in Windows package-script argument",
        ));
    }
    Ok(format!("\"{value}\""))
}

pub fn run(name: &str, args: &[&str]) -> Result<i32, Box<dyn std::error::Error>> {
    let directory = package_directory()?;
    let manifest = directory.join("package.json");
    let package: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
    let script = package
        .get("scripts")
        .and_then(|scripts| scripts.get(name))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| format!("Missing package script {name:?} in {}", manifest.display()))?;

    let mut source = script.to_owned();
    for argument in args {
        source.push(' ');
        #[cfg(not(windows))]
        source.push_str(&shell_quote(argument));
        #[cfg(windows)]
        source.push_str(&shell_quote(argument)?);
    }

    let mut bins: Vec<PathBuf> = directory
        .ancestors()
        .map(|path| path.join("node_modules").join(".bin"))
        .collect();
    if let Some(path) = env::var_os("PATH") {
        bins.extend(env::split_paths(&path));
    }

    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(&source);
        command
    };
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("cmd.exe");
        command.args(["/d", "/v:off", "/s", "/c"]);
        command.raw_arg(format!("\"{source}\""));
        command
    };

    let status = command
        .current_dir(directory)
        .env("PATH", env::join_paths(bins)?)
        .env("NODE_RUN_SCRIPT_NAME", name)
        .env("NODE_RUN_PACKAGE_JSON_PATH", manifest)
        .status()?;
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        Ok(status
            .code()
            .unwrap_or_else(|| 128 + status.signal().unwrap_or(1)))
    }
    #[cfg(not(unix))]
    Ok(status.code().unwrap_or(1))
}
