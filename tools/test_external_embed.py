"""Build and run a separate Cargo project without Tuki's workspace configuration."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="tuki-embed-") as directory:
    project = Path(directory)
    (project / "src").mkdir()
    core = json.dumps((root / "crates/tuki-core").as_posix())
    (project / "Cargo.toml").write_text(
        '[package]\nname = "external-tuki-embed"\nversion = "0.0.0"\nedition = "2024"\n'
        '[dependencies]\ntuki-core = { path = ' + core + ', default-features = false }\n'
        'tokio = { version = "1", features = ["rt", "macros"] }\n'
        '[profile.dev.package.flapc]\nopt-level = 3\n'
    )
    (project / "src/main.rs").write_text(
        '#[tokio::main(flavor = "current_thread")]\n'
        'async fn main() {\n'
        '    let mut runtime = tuki_core::Tuki::new().unwrap();\n'
        '    runtime.execute_main("if (Math.sqrt(49) !== 7) throw new Error(\'bad math\');", None).await.unwrap();\n'
        '}\n'
    )
    env = os.environ.copy()
    for name in ("LADYBIRD_LINKS_AK", "LIBJS_FROM_SOURCE", "LIBJS_ARCHIVE", "LIBJS_ARCHIVE_SHA256",
                 "LLVM_LIBC_INCLUDE_DIR", "CARGO_ENCODED_RUSTFLAGS", "RUSTFLAGS"):
        env.pop(name, None)
    env["CARGO_TARGET_DIR"] = str(root / "target/external-embed")
    if os.name == "nt":
        # Match upstream's Windows VM stack reserve, which is an executable linker setting.
        env["RUSTFLAGS"] = "-C link-arg=/STACK:8388608"
        env["CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER"] = "lld-link"
    subprocess.run(["cargo", "+1.98.0", "run", "--manifest-path", str(project / "Cargo.toml")],
                   cwd=project, env=env, check=True)
