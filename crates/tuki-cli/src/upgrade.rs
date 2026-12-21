//! Upgrade the running executable using a published, checksummed GitHub release.
use std::{ffi::OsString, fs, process::Command};

use clap::Parser;
use serde_json::Value;

use crate::release::{self, MAX_ARCHIVE, REPO, Result, download, extract_binary, verify_checksum};
const API: &str = "https://api.github.com/repos/tukijs/tuki/releases";

#[derive(Parser)]
#[command(name = "tuki upgrade", about = "Install a published Tuki release")]
struct Args {
    /// Install a specific stable release instead of the latest release.
    #[arg(long, value_name = "X.Y.Z")]
    version: Option<String>,
    /// Reinstall even if the selected release matches the running version.
    #[arg(long)]
    force: bool,
}

pub fn command(args: impl IntoIterator<Item = OsString>) -> Result<()> {
    let args = Args::parse_from(std::iter::once(OsString::from("tuki upgrade")).chain(args));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(upgrade(args.version.as_deref(), args.force))
}

fn parse_version(value: &str) -> Result<[u64; 3]> {
    let parts: Vec<_> = value.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|part| {
            part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|byte| byte.is_ascii_digit())
        })
    {
        return Err("expected a stable X.Y.Z version".into());
    }
    Ok([parts[0].parse()?, parts[1].parse()?, parts[2].parse()?])
}

async fn upgrade(requested: Option<&str>, force: bool) -> Result<()> {
    if let Some(version) = requested {
        parse_version(version)?;
    }
    let current = tuki_runtime::version::version();
    let current_number = parse_version(current)?;
    let target = release::host_target().ok_or("no official release for this platform")?;
    let asset = &release::asset_name(target);
    let client = release::client()?;
    let endpoint = match requested {
        Some(version) => format!("{API}/tags/v{version}"),
        None => format!("{API}/latest"),
    };
    let published: Value =
        serde_json::from_slice(&download(&client, &endpoint, 2 * 1024 * 1024, false).await?)?;
    if published["draft"].as_bool() != Some(false)
        || published["prerelease"].as_bool() != Some(false)
    {
        return Err("release is not a published stable release".into());
    }
    let version = published["tag_name"]
        .as_str()
        .and_then(|tag| tag.strip_prefix('v'))
        .ok_or("release has no valid version tag")?;
    let target_number = parse_version(version)?;
    if requested.is_some_and(|requested| requested != version) {
        return Err("release version does not match requested version".into());
    }
    if target_number == current_number && !force {
        println!("Tuki {current} is already installed.");
        return Ok(());
    }
    if requested.is_none() && target_number < current_number {
        println!("Tuki {current} is newer than the latest published release ({version}).");
        return Ok(());
    }

    let base = format!("{REPO}/releases/download/v{version}");
    println!("Downloading release checksums...");
    let manifest = download(&client, &format!("{base}/SHA256SUMS"), 64 * 1024, false).await?;
    println!("Downloading Tuki {version} ({asset})...");
    let archive = download(&client, &format!("{base}/{asset}"), MAX_ARCHIVE, true).await?;
    println!("Verifying SHA-256 checksum...");
    verify_checksum(std::str::from_utf8(&manifest)?, asset, &archive)?;

    let executable = fs::canonicalize(std::env::current_exe()?)?;
    let parent = executable
        .parent()
        .ok_or("executable has no parent directory")?;
    // Same filesystem: Unix replacement is atomic. No extraction into the install directory.
    let staging = tempfile::Builder::new()
        .prefix(".tuki-upgrade-")
        .tempdir_in(parent)?;
    let replacement = staging
        .path()
        .join(if cfg!(windows) { "tuki.exe" } else { "tuki" });
    println!("Extracting Tuki...");
    extract_binary(&archive, asset, &replacement)?;
    println!("Checking the downloaded executable...");
    let result = Command::new(&replacement).arg("--version").output()?;
    let expected = format!("tuki {version}");
    if !result.status.success() || String::from_utf8_lossy(&result.stdout).trim() != expected {
        return Err("downloaded executable failed the version smoke test".into());
    }

    println!("Installing Tuki...");
    #[cfg(not(windows))]
    fs::rename(&replacement, &executable)?;
    #[cfg(windows)]
    {
        // A running PE image cannot be overwritten, but can be renamed.
        let backup = staging.path().join("previous.exe");
        fs::rename(&executable, &backup)?;
        if let Err(error) = fs::rename(&replacement, &executable) {
            if let Err(restore) = fs::rename(&backup, &executable) {
                let recovery = staging.keep();
                return Err(format!(
                    "replacement failed: {error}; rollback failed: {restore}; recover previous.exe from {}",
                    recovery.display()
                ).into());
            }
            return Err(error.into());
        }
        // The old running image may remain locked until this process exits.
        if fs::remove_file(&backup).is_err() {
            let recovery = staging.keep();
            eprintln!(
                "Old executable retained in {}; remove it after upgrade exits.",
                recovery.display()
            );
        }
    }
    println!("Upgraded Tuki {current} to {version}.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_strict_and_numeric() {
        assert_eq!(parse_version("1.2.10").unwrap(), [1, 2, 10]);
        assert!(parse_version("1.2.10").unwrap() > parse_version("1.2.9").unwrap());
        for invalid in ["", "v1.2.3", "1.2", "01.2.3", "1.2.3-beta", "1.2.3\n"] {
            assert!(parse_version(invalid).is_err());
        }
    }
}
