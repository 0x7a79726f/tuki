mod libjs_link;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    emit_release_version()?;
    libjs_link::link_native_libraries()?;
    tuki_transpiler::build::emit_commit_hash()?;
    emit_dependency_versions()?;
    tuki_transpiler::build::compile_directory("src/js")
}

// Record resolved workspace package versions, rather than duplicating constants in JS.
// A source distribution without a lockfile simply omits the affected entries.
fn emit_dependency_versions() -> Result<(), Box<dyn std::error::Error>> {
    let lock = std::path::Path::new("../../Cargo.lock");
    println!("cargo:rerun-if-changed={}", lock.display());
    let contents = match std::fs::read_to_string(lock) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let packages = [
        ("ada-url", "ADA"),
        ("icu_provider", "ICU4X"),
        ("oxc_parser", "OXC"),
        ("oxc_resolver", "OXC_RESOLVER"),
        ("tokio", "TOKIO"),
        ("libregex_rust", "LIBREGEX"),
        ("libunicode_rust", "LIBUNICODE"),
        ("libtextcodec_rust", "LIBTEXTCODEC"),
        ("rustls", "RUSTLS"),
        ("reqwest", "REQWEST"),
        ("hyper", "HYPER"),
        ("ring", "RING"),
    ];
    for (package, key) in packages {
        let versions: std::collections::BTreeSet<_> = contents
            .split("[[package]]")
            .filter_map(|entry| {
                let mut name = None;
                let mut version = None;
                for line in entry.lines().map(str::trim) {
                    if line == "[dependencies]" || line.starts_with("dependencies =") {
                        break;
                    }
                    if let Some(value) = line
                        .strip_prefix("name = \"")
                        .and_then(|v| v.strip_suffix('"'))
                    {
                        name = Some(value);
                    }
                    if let Some(value) = line
                        .strip_prefix("version = \"")
                        .and_then(|v| v.strip_suffix('"'))
                    {
                        version = Some(value);
                    }
                }
                if name == Some(package) { version } else { None }
            })
            .collect();
        // Do not guess which one is linked if the workspace resolves multiple versions.
        if versions.len() == 1 {
            println!(
                "cargo:rustc-env=TUKI_DEP_{key}={}",
                versions.first().unwrap()
            );
        }
    }
    Ok(())
}

fn emit_release_version() -> Result<(), Box<dyn std::error::Error>> {
    let path = "../../TUKI_VERSION.txt";
    println!("cargo:rerun-if-changed={path}");
    let raw = std::fs::read_to_string(path)?;
    let version = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(&raw);
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|part| {
            part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|byte| byte.is_ascii_digit())
                || part.parse::<u64>().is_err()
        })
    {
        return Err("TUKI_VERSION.txt must contain exactly one X.Y.Z release version".into());
    }
    println!("cargo:rustc-env=TUKI_RELEASE_VERSION={version}");
    Ok(())
}
