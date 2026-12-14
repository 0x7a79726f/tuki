"""Validate release version and package a native release artifact."""
import argparse
import hashlib
import pathlib
import re
import subprocess
import tarfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGETS = {
    "aarch64-apple-darwin", "x86_64-apple-darwin",
    "aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu",
    "x86_64-pc-windows-msvc",
}


def version():
    raw = (ROOT / "TUKI_VERSION.txt").read_bytes()
    match = re.fullmatch(rb"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\r?\n)?", raw)
    if not match or any(int(part) > 2**64 - 1 for part in match.groups()):
        raise SystemExit("TUKI_VERSION.txt must contain exactly one X.Y.Z release version")
    return ".".join(part.decode() for part in match.groups())


def package(target, binary, dest):
    expected = "tuki " + version()
    actual = subprocess.check_output([str(binary.resolve()), "--version"], text=True).strip()
    if actual != expected:
        raise SystemExit(f"Expected {expected!r}, got {actual!r}")
    dest.mkdir(parents=True, exist_ok=True)
    windows = target.endswith("windows-msvc")
    name = "tuki.exe" if windows else "tuki"
    files = [(binary, name), (ROOT / "LICENSE", "LICENSE"),
             (ROOT / "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md")]
    stem = dest / ("tuki-" + target)
    if windows:
        with zipfile.ZipFile(str(stem) + ".zip", "w", zipfile.ZIP_DEFLATED) as archive:
            for path, member in files:
                archive.write(path, member)
    else:
        with tarfile.open(str(stem) + ".tar.gz", "w:gz") as archive:
            for path, member in files:
                archive.add(path, arcname=member, recursive=False)


def checksums(dest):
    expected = {f"tuki-{target}" + (".zip" if target.endswith("windows-msvc") else ".tar.gz")
                for target in TARGETS}
    actual = {path.name for path in dest.iterdir() if path.is_file() and path.name != "SHA256SUMS"}
    if expected != actual:
        raise SystemExit(f"Incorrect release asset set: missing {expected - actual}, extra {actual - expected}")
    lines = []
    for name in sorted(expected):
        with (dest / name).open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        lines.append(f"{digest}  {name}\n")
    (dest / "SHA256SUMS").write_bytes("".join(lines).encode("ascii"))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("version")
    pack = sub.add_parser("package")
    pack.add_argument("target", choices=sorted(TARGETS))
    pack.add_argument("binary", type=pathlib.Path)
    pack.add_argument("dest", type=pathlib.Path)
    sums = sub.add_parser("checksums")
    sums.add_argument("dest", type=pathlib.Path)
    args = parser.parse_args()
    if args.command == "version":
        print(version())
    elif args.command == "package":
        package(args.target, args.binary, args.dest)
    else:
        checksums(args.dest)


if __name__ == "__main__":
    main()
