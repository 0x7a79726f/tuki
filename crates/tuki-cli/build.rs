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
        Ok("windows") => {
            // Keep the PE export table in sync with the explicitly retained ABI.
            // Node-API addons using the standard delay-load hook resolve these
            // symbols in the executable. Direct node.exe imports are unsupported.
            let abi = "../../extensions/napi/src/abi.rs";
            println!("cargo:rerun-if-changed={abi}");
            let source = std::fs::read_to_string(abi).expect("read Node-API export list");
            let (_, list) = source
                .split_once("fn retain_symbols()")
                .expect("Node-API export list");
            let (list, _) = list.split_once("]);").expect("end of Node-API export list");
            for line in list.lines() {
                if let Some(symbol) = line.trim().strip_suffix(" as *const (),") {
                    println!("cargo:rustc-link-arg-bin=tuki=/EXPORT:{symbol}");
                }
            }
        }
        _ => {}
    }
}
