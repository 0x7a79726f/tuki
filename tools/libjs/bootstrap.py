#!/usr/bin/env python3
"""Fetch the pinned LibJS sources and build the native libraries Tuki links.

Tuki compiles LibJS and its Rust dependencies through Cargo, from the Ladybird checkout
this script places in `third_party/ladybird`. A few C++ libraries that LibJS's Rust
crates call (AK, LibCore, LibThreading, LibGC, LibTextCodec, LibUnicode), Tuki's LibCore
event-loop bridge, ICU and the other native dependencies are built here with CMake. The
results go to `target/libjs-native/<target>`, which `tuki-core`'s build script links.

Run it once after cloning and again whenever the pins below change:

    python3 tools/libjs/bootstrap.py

Everything this downloads is pinned by revision or checksum. A finished build is reused
when its recorded configuration matches.
"""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

LADYBIRD_REMOTE = "https://github.com/LadybirdBrowser/ladybird.git"
LADYBIRD_REVISION = "6a723286c2e4fe07ae6b2029812530e47e8799e7"
LLVM_REMOTE = "https://github.com/llvm/llvm-project.git"
LLVM_REVISION = "e54169423e7ee5d8b41c2f1b6f7a59000c901ee0"
ICU_VERSION = "78.3"
ICU_URL = (
    "https://github.com/unicode-org/icu/releases/download/release-78.3/icu4c-78.3-sources.tgz"
)
ICU_SHA256 = "3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0"
MACOS_DEPLOYMENT_TARGET = "14.4"

# Cargo loads Ladybird's whole workspace manifest, so every member directory must exist,
# even though Tuki builds only LibJS and the crates it depends on.
LADYBIRD_PATHS = [
    "AK",
    "Libraries",
    "Meta",
    "Services",
    "UI",
    "Utilities/wasm",
    "Tests/LibJS/Rust",
    "Tests/LibGC",
    "Tests/LibWasm",
    "Tests/LibIPC",
    "Documentation",
]

# Bump when the native build's inputs change in a way the recorded configuration misses.
NATIVE_BUILD_VERSION = 2

REPOSITORY = Path(__file__).resolve().parents[2]
THIRD_PARTY = REPOSITORY / "third_party"
NATIVE_SOURCE = REPOSITORY / "crates/tuki-core/native"


def run(command, **options):
    print("+", " ".join(str(part) for part in command), flush=True)
    subprocess.run([str(part) for part in command], check=True, **options)


def output(command, **options):
    return subprocess.run(
        [str(part) for part in command], check=True, capture_output=True, text=True, **options
    ).stdout.strip()


def checkout(directory, remote, revision, paths):
    """Sparse, shallow checkout of one commit. An existing checkout is verified, not replaced."""

    if (directory / ".git").exists():
        head = output(["git", "-C", directory, "rev-parse", "HEAD"])

        if head == revision:
            return

        run(["git", "-C", directory, "fetch", "--depth=1", "--filter=blob:none", "origin", revision])
        run(["git", "-C", directory, "sparse-checkout", "set", *paths])
        run(["git", "-C", directory, "checkout", "--detach", "FETCH_HEAD"])
    else:
        directory.mkdir(parents=True, exist_ok=True)
        run(["git", "init", "--quiet", directory])
        run(["git", "-C", directory, "remote", "add", "origin", remote])
        run(["git", "-C", directory, "sparse-checkout", "set", *paths])
        run(["git", "-C", directory, "fetch", "--depth=1", "--filter=blob:none", "origin", revision])
        run(["git", "-C", directory, "checkout", "--detach", "FETCH_HEAD"])

    head = output(["git", "-C", directory, "rev-parse", "HEAD"])

    if head != revision:
        raise SystemExit(f"{directory} is at {head}, expected {revision}")


def fetch_sources():
    checkout(THIRD_PARTY / "ladybird", LADYBIRD_REMOTE, LADYBIRD_REVISION, LADYBIRD_PATHS)
    checkout(THIRD_PARTY / "llvm", LLVM_REMOTE, LLVM_REVISION, ["libc"])

    # AK includes the math headers as <llvm-libc/...>.
    include = THIRD_PARTY / "llvm-include"
    include.mkdir(exist_ok=True)
    link = include / "llvm-libc"

    if not link.exists():
        link.symlink_to("../llvm/libc", target_is_directory=True)


def host_target():
    machine = platform.machine().lower()
    architecture = {"arm64": "aarch64", "aarch64": "aarch64", "x86_64": "x86_64", "amd64": "x86_64"}

    if machine not in architecture:
        raise SystemExit(f"Unsupported architecture: {machine}")

    system = platform.system()

    if system == "Darwin":
        return f"{architecture[machine]}-apple-darwin"

    if system == "Linux":
        return f"{architecture[machine]}-unknown-linux-gnu"

    raise SystemExit(
        f"Unsupported host system: {system}. Windows builds are not implemented yet; "
        "see docs/builds.md."
    )


def toolchain(target):
    """Compilers and flags. The CPU baselines match upstream's portable configuration."""

    if target.endswith("apple-darwin"):
        cpu = "-mcpu=apple-m1" if target.startswith("aarch64") else "-march=x86-64-v2"
        flags = f"-mmacosx-version-min={MACOS_DEPLOYMENT_TARGET} {cpu}"

        return {"CC": "clang", "CXX": "clang++", "CFLAGS": flags, "CXXFLAGS": flags}

    cpu = "-march=armv8.2-a" if target.startswith("aarch64") else "-march=x86-64-v2"
    compiler = os.environ.get("TUKI_LIBJS_CLANG", "clang")

    return {
        "CC": compiler,
        "CXX": compiler.replace("clang", "clang++", 1),
        "CFLAGS": cpu,
        "CXXFLAGS": cpu,
    }


def download(url, destination, sha256):
    if not destination.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        partial = destination.with_suffix(".partial")
        print(f"Downloading {url}", flush=True)

        with urllib.request.urlopen(url) as response, partial.open("wb") as file:
            shutil.copyfileobj(response, file)

        partial.rename(destination)

    digest = hashlib.sha256(destination.read_bytes()).hexdigest()

    if digest != sha256:
        destination.unlink()
        raise SystemExit(f"Checksum mismatch for {url}: {digest}")


def build_icu(root, target, tools, jobs):
    prefix = root / "icu"

    if (prefix / "lib/libicuuc.a").exists():
        return prefix

    archive = REPOSITORY / "target/libjs-downloads" / f"icu4c-{ICU_VERSION}-sources.tgz"
    download(ICU_URL, archive, ICU_SHA256)
    source = root / "icu-source"
    build = root / "icu-build"
    shutil.rmtree(source, ignore_errors=True)
    shutil.rmtree(build, ignore_errors=True)
    source.mkdir(parents=True)
    build.mkdir(parents=True)

    with tarfile.open(archive) as file:
        for member in file.getmembers():
            parts = Path(member.name).parts[1:]

            if not parts:
                continue

            member.name = str(Path(*parts))
            file.extract(member, source, filter="data")

    environment = os.environ | tools
    configure = "MacOSX" if target.endswith("apple-darwin") else "Linux"
    run(
        [
            source / "source/runConfigureICU",
            configure,
            f"--prefix={prefix}",
            "--enable-static",
            "--disable-shared",
            "--disable-tests",
            "--disable-samples",
            "--with-data-packaging=static",
        ],
        cwd=build,
        env=environment,
    )
    run(["make", f"-j{jobs}"], cwd=build, env=environment)
    run(["make", "install"], cwd=build, env=environment)

    # Some ICU configurations name static archives libsicu*.a.
    for component in ["i18n", "uc", "data"]:
        alternative = prefix / f"lib/libsicu{component}.a"
        expected = prefix / f"lib/libicu{component}.a"

        if alternative.exists() and not expected.exists():
            expected.symlink_to(alternative.name)

    shutil.rmtree(source)
    shutil.rmtree(build)

    return prefix


def build_native(root, target, tools, icu, jobs):
    build = root / "build"
    environment = os.environ | tools | {"RUSTUP_TOOLCHAIN": rust_toolchain()}
    configure = [
        "cmake",
        "-S",
        NATIVE_SOURCE,
        "-B",
        build,
        "-DCMAKE_BUILD_TYPE=Release",
        f"-DCMAKE_PREFIX_PATH={icu}",
        f"-DCMAKE_C_COMPILER={tools['CC']}",
        f"-DCMAKE_CXX_COMPILER={tools['CXX']}",
        f"-DLADYBIRD_SOURCE_DIR={THIRD_PARTY / 'ladybird'}",
        f"-DLLVM_LIBC_INCLUDE_DIR={THIRD_PARTY / 'llvm-include'}",
        f"-DTUKI_LADYBIRD_REVISION={LADYBIRD_REVISION}",
    ]

    if target.endswith("apple-darwin"):
        configure.append(f"-DCMAKE_OSX_DEPLOYMENT_TARGET={MACOS_DEPLOYMENT_TARGET}")

    run(configure, env=environment)
    run(
        ["cmake", "--build", build, "--target", "tuki_core_tokio", "LibGC", "LibUnicode", f"-j{jobs}"],
        env=environment,
    )

    return build


def rust_toolchain():
    text = (REPOSITORY / "rust-toolchain.toml").read_text()

    for line in text.splitlines():
        if line.strip().startswith("channel"):
            return line.split("=", 1)[1].strip().strip('"')

    raise SystemExit("rust-toolchain.toml has no channel")


def configuration(target, tools):
    sources = sorted(
        [path.relative_to(REPOSITORY).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()]
        for path in NATIVE_SOURCE.iterdir()
        if path.is_file()
    )

    return {
        "version": NATIVE_BUILD_VERSION,
        "target": target,
        "ladybird": LADYBIRD_REVISION,
        "llvm": LLVM_REVISION,
        "icu": ICU_VERSION,
        "rust": rust_toolchain(),
        "compiler": output([tools["CXX"], "--version"]).splitlines()[0],
        "cmake": output(["cmake", "--version"]).splitlines()[0],
        "flags": tools["CXXFLAGS"],
        "macos_deployment_target": (
            MACOS_DEPLOYMENT_TARGET if target.endswith("apple-darwin") else None
        ),
        "sources": sources,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--fetch-only", action="store_true", help="only fetch the pinned sources")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 4)
    parser.add_argument("--print-configuration", action="store_true")
    args = parser.parse_args()

    if args.fetch_only:
        fetch_sources()
        return

    target = host_target()
    tools = toolchain(target)
    expected = configuration(target, tools)

    if args.print_configuration:
        print(json.dumps(expected, indent=2))
        return

    fetch_sources()

    root = Path(os.environ.get("TUKI_LIBJS_NATIVE_DIR", REPOSITORY / "target/libjs-native")) / target
    stamp = root / "configuration.json"

    inputs = root / "inputs.json"
    source_contents = {
        path.name: path.read_text()
        for path in sorted(NATIVE_SOURCE.iterdir())
        if path.is_file()
    }

    if (
        stamp.exists()
        and json.loads(stamp.read_text()) == expected
        and inputs.exists()
        and json.loads(inputs.read_text()) == source_contents
    ):
        print(f"Native LibJS dependencies are up to date in {root}")
        return

    stamp.unlink(missing_ok=True)
    root.mkdir(parents=True, exist_ok=True)
    icu = build_icu(root, target, tools, args.jobs)
    build_native(root, target, tools, icu, args.jobs)
    inputs.write_text(json.dumps(source_contents, indent=2) + "\n")
    stamp.write_text(json.dumps(expected, indent=2) + "\n")
    print(f"Native LibJS dependencies are ready in {root}")


if __name__ == "__main__":
    sys.exit(main())
