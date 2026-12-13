use sha2::{Digest, Sha256};
use std::{env, fs, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Pin the same immutable sources as the official Rust bindings. The custom
    // build enables patterns and supplies the one Ada library to both APIs.
    let manifest: serde_json::Value =
        serde_json::from_str(&fs::read_to_string("vendor/manifest.json")?)?;

    for name in ["ada.h", "ada.cpp", "ada_c.h", "LICENSE-MIT"] {
        let path = Path::new("vendor").join(name);
        let digest = format!("{:x}", Sha256::digest(fs::read(&path)?));

        if manifest["files"][name].as_str() != Some(digest.as_str()) {
            return Err(format!("Ada source checksum mismatch: {}", path.display()).into());
        }

        println!("cargo:rerun-if-changed={}", path.display());
    }

    println!("cargo:rerun-if-changed=vendor/manifest.json");
    println!("cargo:rerun-if-changed=native/pattern.cpp");
    println!("cargo:rerun-if-changed=native/pattern.h");
    println!("cargo:rerun-if-env-changed=TUKI_LIBJS_CLANG");

    let mut build = cc::Build::new();

    build.cpp(true).std("c++20").include("vendor");

    if cfg!(feature = "patterns") {
        build
            .file("native/pattern.cpp")
            .define("ADA_INCLUDE_URL_PATTERN", "1");
    } else {
        build
            .file("vendor/ada.cpp")
            .define("ADA_INCLUDE_URL_PATTERN", "0");
    }

    if env::var("TARGET")?.ends_with("windows-msvc") {
        build
            .compiler(env::var("TUKI_LIBJS_CLANG").unwrap_or_else(|_| "clang-cl".into()))
            .flag("/EHsc");
    } else {
        let compiler = env::var("TUKI_LIBJS_CLANG")
            .map(|compiler| compiler.replacen("clang", "clang++", 1))
            .unwrap_or_else(|_| "clang++".into());

        build.compiler(compiler);
    }

    build.compile("tuki_ada");

    Ok(())
}
