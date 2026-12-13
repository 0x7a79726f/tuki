//! Compile the Tokio bridge against the exact headers provided by libjs-sys.
//! The native archives are linked in the same order as the original CMake build.

use std::{env, path::PathBuf};

type BuildResult<T> = Result<T, Box<dyn std::error::Error>>;
const LADYBIRD_REVISION: &str = "6a723286c2e4fe07ae6b2029812530e47e8799e7";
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

pub fn link_native_libraries() -> BuildResult<()> {
    let revision = env::var("DEP_LIBJS_REVISION")?;
    if revision != LADYBIRD_REVISION {
        return Err(
            format!("LibJS native revision {revision} does not match {LADYBIRD_REVISION}").into(),
        );
    }
    let include = PathBuf::from(env::var_os("DEP_LIBJS_INCLUDE").ok_or("missing LibJS headers")?);
    let lib = PathBuf::from(env::var_os("DEP_LIBJS_LIB").ok_or("missing LibJS archives")?);
    let out = PathBuf::from(env::var_os("OUT_DIR").ok_or("missing OUT_DIR")?);
    let target = env::var("TARGET")?;
    let windows = target.ends_with("windows-msvc");
    let macos = target.ends_with("apple-darwin");

    println!("cargo:rerun-if-changed=native/core_tokio.cpp");
    println!("cargo:rerun-if-env-changed=TUKI_LIBJS_CLANG");
    println!("cargo:rerun-if-env-changed=CXXFLAGS");
    println!("cargo:rerun-if-env-changed=AR");
    println!("cargo:rerun-if-changed={}", include.display());
    println!("cargo:rerun-if-changed={}", lib.display());
    println!("cargo:rustc-env=TUKI_LIBJS_REVISION={revision}");

    let mut bridge = cc::Build::new();
    bridge
        .cpp(true)
        .cargo_metadata(false)
        .file("native/core_tokio.cpp")
        .define("NDEBUG", None)
        .opt_level(3)
        .debug(false)
        .warnings(true);

    // Keep warnings in the adapter enabled without diagnosing third-party headers.
    for directory in [
        include.join("generated"),
        include.join("generated/Libraries"),
        include.join("ladybird"),
        include.join("ladybird/Libraries"),
        include.join("dependencies/mimalloc"),
        include.join("dependencies/fast_float"),
        include.join("dependencies/simdutf"),
        include.join("dependencies/zmij"),
        include.join("icu"),
        include.clone(),
    ] {
        bridge.flag(if windows { "/imsvc" } else { "-isystem" });
        bridge.flag(directory.as_os_str());
    }

    if windows {
        bridge
            .compiler(env::var("TUKI_LIBJS_CLANG").unwrap_or_else(|_| "clang-cl".into()))
            .flag("/std:c++latest")
            .flag("/EHs-")
            .flag("/clang:-march=x86-64-v2")
            .flag("/clang:-ffp-contract=off")
            .flag("/Zc:inline")
            .flag("/Zc:dllexportInlines-")
            .flag("/Gw")
            .flag("/Gy")
            .flag("/guard:cf")
            .define("U_STATIC_IMPLEMENTATION", None)
            .define("_CRT_SECURE_NO_WARNINGS", None)
            .define("_CRT_NONSTDC_NO_WARNINGS", None)
            .define("_USE_MATH_DEFINES", None)
            .define("NOMINMAX", None)
            .define("WIN32_LEAN_AND_MEAN", None)
            .define("_WIN32_WINNT", "0x0A00")
            .define("WINVER", "0x0A00")
            .static_crt(false);
    } else {
        let compiler = env::var("TUKI_LIBJS_CLANG").map_or_else(
            |_| "clang++".to_owned(),
            |compiler| compiler.replacen("clang", "clang++", 1),
        );
        let cpu = if macos && target.starts_with("aarch64") {
            "-mcpu=apple-m1"
        } else if target.starts_with("aarch64") {
            "-march=armv8.2-a"
        } else {
            "-march=x86-64-v2"
        };
        bridge
            .compiler(compiler)
            .flag("-std=c++2b")
            .flag(cpu)
            .flag("-fno-exceptions")
            .flag("-ffp-contract=off")
            .flag("-fsigned-char")
            .flag("-fconstexpr-steps=16777216")
            .pic(true);
        if macos {
            bridge.flag("-mmacosx-version-min=14.4");
        }
    }
    bridge.try_compile("tuki_core_tokio")?;

    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", lib.display());
    // Preserve the native link order and defer archives to the final executable.
    // This resolves calls between the Rust engine, bridge and native libraries.
    for archive in ARCHIVES {
        println!("cargo:rustc-link-lib=static:-bundle={archive}");
    }
    if macos {
        for library in ["c++", "iconv"] {
            println!("cargo:rustc-link-lib=dylib={library}");
        }
        for framework in [
            "CoreFoundation",
            "CoreGraphics",
            "CoreLocation",
            "CoreServices",
            "Foundation",
            "IOSurface",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    } else if windows {
        for library in [
            "ntdll", "bcrypt", "dbghelp", "user32", "ws2_32", "iphlpapi", "psapi", "advapi32",
            "shell32", "ole32",
        ] {
            println!("cargo:rustc-link-lib=dylib={library}");
        }
        println!("cargo:rustc-link-lib=static:-bundle=clang_rt.builtins-x86_64");
    } else {
        for library in ["stdc++", "m", "dl", "pthread"] {
            println!("cargo:rustc-link-lib=dylib={library}");
        }
    }
    Ok(())
}
