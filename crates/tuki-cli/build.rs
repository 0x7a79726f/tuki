fn main() {
    // Node-API addons resolve these C symbols in the hosting executable.
    // Embedders that provide their own executable need equivalent linker flags.
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("linux" | "freebsd" | "openbsd" | "netbsd" | "dragonfly") => {
            println!("cargo:rustc-link-arg-bin=tuki=-Wl,--export-dynamic");
        }
        Ok("macos") => {
            println!("cargo:rustc-link-arg-bin=tuki=-Wl,-export_dynamic");
        }
        _ => {}
    }
}
