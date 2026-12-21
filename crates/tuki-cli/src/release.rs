//! Published Tuki releases: their assets, checksums and executables. `tuki upgrade`
//! installs them, and `tuki compile --target` builds on them.
use std::{
    error::Error,
    fs::{self, File},
    io::{self, Cursor, IsTerminal, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use ring::digest::{SHA256, digest};

pub type Result<T> = std::result::Result<T, Box<dyn Error>>;

pub const REPO: &str = "https://github.com/tukijs/tuki";
pub const MAX_ARCHIVE: usize = 256 * 1024 * 1024;
const MAX_BINARY: u64 = 256 * 1024 * 1024;

/// The platforms Tuki publishes executables for, by Rust target name.
pub const TARGETS: [&str; 5] = [
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "aarch64-unknown-linux-gnu",
    "x86_64-unknown-linux-gnu",
    "x86_64-pc-windows-msvc",
];

/// The target of the running executable, when Tuki publishes executables for it.
pub fn host_target() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("aarch64-apple-darwin"),
        ("macos", "x86_64") => Some("x86_64-apple-darwin"),
        ("linux", "aarch64") if cfg!(target_env = "gnu") => Some("aarch64-unknown-linux-gnu"),
        ("linux", "x86_64") if cfg!(target_env = "gnu") => Some("x86_64-unknown-linux-gnu"),
        ("windows", "x86_64") if cfg!(target_env = "msvc") => Some("x86_64-pc-windows-msvc"),
        _ => None,
    }
}

/// The release archive that contains the executable for `target`.
pub fn asset_name(target: &str) -> String {
    if target.contains("windows") {
        format!("tuki-{target}.zip")
    } else {
        format!("tuki-{target}.tar.gz")
    }
}

/// An HTTPS client for release downloads.
pub fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .https_only(true)
        .user_agent(format!("Tuki/{}", tuki_runtime::version::version()))
        .timeout(Duration::from_secs(300))
        .build()?)
}

/// Download the executable for `target` from the release `version`, verify it against
/// the release checksums, and extract it to `path`, which must not exist.
pub async fn download_executable(
    client: &reqwest::Client,
    version: &str,
    target: &str,
    path: &Path,
) -> Result<()> {
    let asset = asset_name(target);
    let base = format!("{REPO}/releases/download/v{version}");
    let manifest = download(client, &format!("{base}/SHA256SUMS"), 64 * 1024, false).await?;
    let archive = download(client, &format!("{base}/{asset}"), MAX_ARCHIVE, true).await?;

    verify_checksum(std::str::from_utf8(&manifest)?, &asset, &archive)?;
    extract_binary(&archive, &asset, path)
}

/// The directory for downloaded files: `TUKI_CACHE_DIR`, or the platform's cache
/// directory.
pub fn cache_directory() -> Result<PathBuf> {
    if let Some(directory) = std::env::var_os("TUKI_CACHE_DIR").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(directory));
    }

    let home = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
    let directory = if cfg!(windows) {
        home("LOCALAPPDATA").map(|directory| PathBuf::from(directory).join("tuki").join("cache"))
    } else if cfg!(target_os = "macos") {
        home("HOME").map(|directory| PathBuf::from(directory).join("Library/Caches/tuki"))
    } else {
        home("XDG_CACHE_HOME")
            .map(|directory| PathBuf::from(directory).join("tuki"))
            .or_else(|| home("HOME").map(|directory| PathBuf::from(directory).join(".cache/tuki")))
    };

    directory.ok_or_else(|| "cannot find a cache directory; set TUKI_CACHE_DIR".into())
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

pub async fn download(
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

pub fn verify_checksum(manifest: &str, name: &str, bytes: &[u8]) -> Result<()> {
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

pub fn extract_binary(bytes: &[u8], name: &str, path: &Path) -> Result<()> {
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
    fn checksums_reject_missing_duplicate_and_modified_assets() {
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let manifest = format!("{hash}  tuki.tar.gz\n");
        assert!(verify_checksum(&manifest, "tuki.tar.gz", b"abc").is_ok());
        assert!(verify_checksum(&manifest, "tuki.tar.gz", b"abd").is_err());
        assert!(verify_checksum(&manifest, "other", b"abc").is_err());
        assert!(verify_checksum(&manifest.repeat(2), "tuki.tar.gz", b"abc").is_err());
    }

    #[test]
    fn the_host_target_is_a_published_target() {
        if let Some(target) = host_target() {
            assert!(TARGETS.contains(&target));
        }
        assert_eq!(
            asset_name("x86_64-pc-windows-msvc"),
            "tuki-x86_64-pc-windows-msvc.zip"
        );
        assert_eq!(
            asset_name("aarch64-apple-darwin"),
            "tuki-aarch64-apple-darwin.tar.gz"
        );
    }
}
