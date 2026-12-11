use std::{
    env,
    error::Error,
    fs,
    path::{Path, PathBuf},
};

mod git;

pub use git::{
    Detection, InvalidOverride, OUTPUT_VARIABLE, OVERRIDE_VARIABLE, detect, emit_commit_hash,
    parse_override,
};

fn compile_tree(root: &Path, directory: &Path, output: &Path) -> Result<(), Box<dyn Error>> {
    // Watching directories also detects newly added or removed built-ins.
    println!("cargo:rerun-if-changed={}", directory.display());

    let mut entries = fs::read_dir(directory)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let path = entry.path();

        if path.is_dir() {
            compile_tree(root, &path, output)?;
            continue;
        }

        if path.extension().is_none_or(|extension| extension != "ts")
            || path.to_string_lossy().ends_with(".d.ts")
        {
            continue;
        }

        println!("cargo:rerun-if-changed={}", path.display());

        let relative = path.strip_prefix(root)?;
        let identity = path.to_string_lossy().replace('\\', "/");
        let source = fs::read_to_string(&path)?;
        let result = crate::transpile(&source, &identity, &Default::default())?;
        let javascript = output.join(relative).with_extension("js");
        let source_map = output.join(relative).with_extension("js.map");

        if let Some(parent) = javascript.parent() {
            fs::create_dir_all(parent)?;
        }

        fs::write(javascript, result.javascript)?;
        fs::write(source_map, result.source_map.to_json_string())?;
    }

    Ok(())
}

pub fn compile_to(root: &Path, output: &Path) -> Result<(), Box<dyn Error>> {
    // OUT_DIR survives rebuilds. Deleted sources must not leave embeddable stale code.
    match fs::remove_dir_all(output) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }

    compile_tree(root, root, output)
}

/// Compile a package's TypeScript tree into its Cargo output directory.
pub fn compile_directory(source: impl AsRef<Path>) -> Result<(), Box<dyn Error>> {
    let root =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").ok_or("Missing manifest directory")?)
            .join(source);
    let output = PathBuf::from(env::var_os("OUT_DIR").ok_or("Missing Cargo output directory")?)
        .join("builtins");

    compile_to(&root, &output)
}
