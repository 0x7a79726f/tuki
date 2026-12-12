//! Links the native libraries that LibJS's Rust crates call.
//!
//! `tools/libjs/bootstrap.py` builds them into `target/libjs-native/<target>`, or into
//! `$TUKI_LIBJS_NATIVE_DIR/<target>` when that variable is set. Cargo builds LibJS itself.

use std::{
    env, fs,
    path::{Path, PathBuf},
};

type BuildResult<T> = Result<T, Box<dyn std::error::Error>>;

const BOOTSTRAP_HINT: &str = "run `python3 tools/libjs/bootstrap.py` from the repository root";

// Archive directories inside the CMake build tree, relative to `build/`.
const ARCHIVE_DIRECTORIES: &[&str] = &[
    ".",
    "Libraries/LibGC",
    "Libraries/LibThreading",
    "Libraries/LibCore",
    "Libraries/LibTextCodec",
    "Libraries/LibUnicode",
    "AK",
    "_deps/mimalloc-build",
    "_deps/zmij-build",
    "_deps/simdutf-build/src",
];

// Order matters for single-pass linkers: each archive precedes the archives it calls.
const ARCHIVES: &[&str] = &[
    "tuki_core_tokio",
    "lagom-gc",
    "lagom-threading",
    "lagom-core",
    "lagom-textcodec",
    "lagom-unicode",
    "lagom-ak",
    "mimalloc",
    "zmij",
    "simdutf",
    "icui18n",
    "icuuc",
    "icudata",
];

const MACOS_FRAMEWORKS: &[&str] = &[
    "CoreFoundation",
    "CoreGraphics",
    "CoreLocation",
    "CoreServices",
    "Foundation",
    "IOSurface",
];

pub fn link_native_libraries() -> BuildResult<()> {
    println!("cargo:rerun-if-env-changed=TUKI_LIBJS_NATIVE_DIR");

    let manifest_directory = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?);
    let repository = manifest_directory
        .parent()
        .and_then(Path::parent)
        .ok_or("tuki-core is expected at crates/tuki-core")?;
    let target = env::var("TARGET")?;
    let native_root = match env::var_os("TUKI_LIBJS_NATIVE_DIR") {
        Some(directory) => PathBuf::from(directory),
        None => repository.join("target/libjs-native"),
    };
    let native = native_root.join(&target);

    check_configuration(repository, &native, &target)?;

    let build = native.join("build");

    for directory in ARCHIVE_DIRECTORIES {
        println!(
            "cargo:rustc-link-search=native={}",
            build.join(directory).display()
        );
    }

    println!(
        "cargo:rustc-link-search=native={}",
        native.join("icu/lib").display()
    );

    // `-bundle` keeps the archives out of tuki-core's rlib, so the final link sees them
    // after the Rust crates and resolves calls from C++ back into Rust.
    for archive in ARCHIVES {
        println!("cargo:rustc-link-lib=static:-bundle={archive}");
    }

    if env::var("CARGO_CFG_TARGET_OS")? == "macos" {
        println!("cargo:rustc-link-lib=dylib=c++");
        println!("cargo:rustc-link-lib=dylib=iconv");

        for framework in MACOS_FRAMEWORKS {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    } else if env::var("CARGO_CFG_TARGET_OS")? == "windows" {
        for library in [
            "ntdll", "bcrypt", "dbghelp", "user32", "ws2_32", "iphlpapi", "psapi", "advapi32",
            "shell32", "ole32",
        ] {
            println!("cargo:rustc-link-lib=dylib={library}");
        }
        // AK uses compiler-rt integer builtins. Locate the library shipped with clang-cl.
        let compiler = env::var("TUKI_LIBJS_CLANG").unwrap_or_else(|_| "clang-cl".into());
        println!("cargo:rerun-if-env-changed=TUKI_LIBJS_CLANG");
        let output = std::process::Command::new(compiler)
            .arg("--print-file-name=clang_rt.builtins-x86_64.lib")
            .output()?;
        if !output.status.success() {
            return Err("clang-cl could not locate compiler-rt".into());
        }
        let filename = String::from_utf8(output.stdout)?;
        let archive = Path::new(filename.trim());
        if !archive.is_file() {
            return Err("clang-cl compiler-rt builtins archive is missing".into());
        }
        let directory = archive
            .parent()
            .ok_or("compiler-rt archive has no parent")?;
        println!("cargo:rustc-link-search=native={}", directory.display());
        println!("cargo:rustc-link-lib=static=clang_rt.builtins-x86_64");
    } else {
        for library in ["stdc++", "m", "dl", "pthread"] {
            println!("cargo:rustc-link-lib=dylib={library}");
        }
    }

    Ok(())
}

// Rejects native builds from other Ladybird revisions or older bridge sources. The full
// comparison lives in bootstrap.py; this catches a forgotten rerun.
fn check_configuration(repository: &Path, native: &Path, target: &str) -> BuildResult<()> {
    let stamp = native.join("configuration.json");
    let checkout_head = repository.join("third_party/ladybird/.git/HEAD");
    let native_sources = repository.join("crates/tuki-core/native");

    println!("cargo:rerun-if-changed={}", stamp.display());
    println!("cargo:rerun-if-changed={}", checkout_head.display());
    println!("cargo:rerun-if-changed={}", native_sources.display());

    let text = fs::read_to_string(&stamp).map_err(|error| {
        format!(
            "missing native LibJS build at {} ({error}); {BOOTSTRAP_HINT}",
            native.display(),
        )
    })?;
    let configuration: serde_json::Value = serde_json::from_str(&text)?;

    if configuration["target"] != target {
        return Err(format!(
            "{} was built for another target; {BOOTSTRAP_HINT}",
            stamp.display()
        )
        .into());
    }

    let checkout_revision = fs::read_to_string(&checkout_head)
        .map_err(|error| format!("missing Ladybird checkout ({error}); {BOOTSTRAP_HINT}"))?;

    if configuration["ladybird"] != checkout_revision.trim() {
        return Err(format!(
            "the native LibJS build does not match third_party/ladybird; {BOOTSTRAP_HINT}",
        )
        .into());
    }

    let revision = checkout_revision.trim();

    if revision.len() != 40 || !revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("unexpected Ladybird revision {revision:?}; {BOOTSTRAP_HINT}").into());
    }

    println!("cargo:rustc-env=TUKI_LIBJS_REVISION={revision}");

    let inputs = native.join("inputs.json");

    println!("cargo:rerun-if-changed={}", inputs.display());
    crate::libjs_inputs::validate(&native_sources, &inputs)
        .map_err(|error| format!("{error}; {BOOTSTRAP_HINT}"))?;

    Ok(())
}
