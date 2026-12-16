//! Upgrade the running executable using a published, checksummed GitHub release.
use std::{
    error::Error,
    ffi::OsString,
    fs::{self, File},
    io::{self, Cursor, IsTerminal, Read, Write},
    path::Path,
    process::Command,
    time::{Duration, Instant},
};

use clap::Parser;
use ring::digest::{SHA256, digest};
use serde_json::Value;

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const REPO: &str = "https://github.com/tukijs/tuki";
const API: &str = "https://api.github.com/repos/tukijs/tuki/releases";
const MAX_ARCHIVE: usize = 256 * 1024 * 1024;
const MAX_BINARY: u64 = 256 * 1024 * 1024;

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

fn asset_name() -> Result<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Ok("tuki-aarch64-apple-darwin.tar.gz"),
        ("macos", "x86_64") => Ok("tuki-x86_64-apple-darwin.tar.gz"),
        ("linux", "aarch64") if cfg!(target_env = "gnu") => {
            Ok("tuki-aarch64-unknown-linux-gnu.tar.gz")
        }
        ("linux", "x86_64") if cfg!(target_env = "gnu") => {
            Ok("tuki-x86_64-unknown-linux-gnu.tar.gz")
        }
        ("windows", "x86_64") if cfg!(target_env = "msvc") => Ok("tuki-x86_64-pc-windows-msvc.zip"),
        _ => Err("no official release for this platform".into()),
    }
}

fn download_progress(received: usize, total: Option<u64>) -> String {
    const WIDTH: usize = 24;
    const MIB: f64 = 1024.0 * 1024.0;
    let received_mib = received as f64 / MIB;
    if let Some(total) = total.filter(|&total| total > 0) {
        let fraction = (received as f64 / total as f64).min(1.0);
        let filled = (fraction * WIDTH as f64) as usize;
        format!(
            "[{}{}] {:3.0}% {:6.1}/{:.1} MiB",
            "#".repeat(filled),
            "-".repeat(WIDTH - filled),
            (fraction * 100.0).floor(),
            received_mib,
            total as f64 / MIB,
        )
    } else {
        format!("Downloaded {received_mib:6.1} MiB")
    }
}

fn show_download_progress(received: usize, total: Option<u64>) {
    let mut stderr = io::stderr().lock();
    let _ = write!(stderr, "\r{}", download_progress(received, total));
    let _ = stderr.flush();
}

async fn download(
    client: &reqwest::Client,
    url: &str,
    limit: usize,
    progress: bool,
) -> Result<Vec<u8>> {
    let mut response = client.get(url).send().await?.error_for_status()?;
    let total = response.content_length();
    if total.is_some_and(|size| size > limit as u64) {
        return Err("release response exceeds size limit".into());
    }

    let interactive = progress && io::stderr().is_terminal();
    let mut last_update = Instant::now();
    let mut bytes = Vec::new();
    if interactive {
        show_download_progress(0, total);
    }

    let result: Result<()> = async {
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > limit - bytes.len() {
                return Err("release response exceeds size limit".into());
            }
            bytes.extend_from_slice(&chunk);
            if interactive && last_update.elapsed() >= Duration::from_millis(100) {
                show_download_progress(bytes.len(), total);
                last_update = Instant::now();
            }
        }
        Ok(())
    }
    .await;

    if interactive {
        if result.is_ok() {
            show_download_progress(bytes.len(), total);
        }
        let _ = writeln!(io::stderr());
    }
    result?;
    Ok(bytes)
}

fn verify_checksum(manifest: &str, name: &str, bytes: &[u8]) -> Result<()> {
    let mut matches = manifest.lines().filter_map(|line| {
        let (hash, file) = line.split_once("  ")?;
        (file == name).then_some(hash)
    });
    let expected = matches.next().ok_or("release checksum is missing")?;
    if matches.next().is_some()
        || expected.len() != 64
        || !expected.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("invalid or duplicate release checksum".into());
    }
    let actual: String = digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if !actual.eq_ignore_ascii_case(expected) {
        return Err("SHA-256 verification failed".into());
    }
    Ok(())
}

fn copy_binary(mut source: impl Read, output: &mut File, size: u64) -> Result<()> {
    if size == 0 || size > MAX_BINARY {
        return Err("invalid executable size".into());
    }
    let written = io::copy(&mut source.by_ref().take(MAX_BINARY + 1), output)?;
    if written != size {
        return Err("executable length does not match archive".into());
    }
    output.flush()?;
    output.sync_all()?;
    Ok(())
}

fn extract_binary(bytes: &[u8], name: &str, path: &Path) -> Result<()> {
    let mut output = File::options().write(true).create_new(true).open(path)?;
    if name.ends_with(".zip") {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
        let mut entry = archive.by_name("tuki.exe")?;
        if !entry.is_file() {
            return Err("release executable is not a regular file".into());
        }
        let size = entry.size();
        copy_binary(&mut entry, &mut output, size)?;
    } else {
        let decoder = flate2::read::GzDecoder::new(bytes);
        let mut archive = tar::Archive::new(decoder);
        let mut found = false;
        for entry in archive.entries()? {
            let mut entry = entry?;
            if entry.path()?.as_ref() != Path::new("tuki") {
                continue;
            }
            if found || !entry.header().entry_type().is_file() {
                return Err("invalid or duplicate release executable".into());
            }
            let size = entry.size();
            copy_binary(&mut entry, &mut output, size)?;
            found = true;
        }
        if !found {
            return Err("release archive does not contain tuki".into());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
    }
    Ok(())
}

async fn upgrade(requested: Option<&str>, force: bool) -> Result<()> {
    if let Some(version) = requested {
        parse_version(version)?;
    }
    let current = tuki_runtime::version::version();
    let current_number = parse_version(current)?;
    let asset = asset_name()?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .user_agent(format!("Tuki/{current}"))
        .timeout(Duration::from_secs(300))
        .build()?;
    let endpoint = match requested {
        Some(version) => format!("{API}/tags/v{version}"),
        None => format!("{API}/latest"),
    };
    let release: Value = serde_json::from_slice(
        &download(&client, &endpoint, 2 * 1024 * 1024, false).await?,
    )?;
    if release["draft"].as_bool() != Some(false) || release["prerelease"].as_bool() != Some(false) {
        return Err("release is not a published stable release".into());
    }
    let version = release["tag_name"]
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
    fn download_progress_handles_known_and_unknown_sizes() {
        assert_eq!(
            download_progress(1024 * 1024, Some(2 * 1024 * 1024)),
            "[############------------]  50%    1.0/2.0 MiB"
        );
        assert!(download_progress(100, Some(100)).contains("100%"));
        assert!(download_progress(101, Some(100)).contains("100%"));
        assert_eq!(
            download_progress(1024 * 1024, None),
            "Downloaded    1.0 MiB"
        );
        assert_eq!(download_progress(0, Some(0)), download_progress(0, None));
    }

    #[test]
    fn versions_are_strict_and_numeric() {
        assert_eq!(parse_version("1.2.10").unwrap(), [1, 2, 10]);
        assert!(parse_version("1.2.10").unwrap() > parse_version("1.2.9").unwrap());
        for invalid in ["", "v1.2.3", "1.2", "01.2.3", "1.2.3-beta", "1.2.3\n"] {
            assert!(parse_version(invalid).is_err());
        }
    }

    #[test]
    fn checksums_reject_missing_duplicate_and_modified_assets() {
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let manifest = format!("{hash}  tuki.tar.gz\n");
        assert!(verify_checksum(&manifest, "tuki.tar.gz", b"abc").is_ok());
        assert!(verify_checksum(&manifest, "tuki.tar.gz", b"abd").is_err());
        assert!(verify_checksum(&manifest, "other", b"abc").is_err());
        assert!(verify_checksum(&manifest.repeat(2), "tuki.tar.gz", b"abc").is_err());
    }
}
