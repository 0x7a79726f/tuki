#!/bin/sh
set -eu

repo=https://github.com/tukijs/tuki
version=${TUKI_VERSION:-}
prefix=${TUKI_INSTALL:-"$HOME/.tuki"}

fail() { printf '%s\n' "$*" >&2; exit 1; }
fetch() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --connect-timeout 15 "$@"; }
download() {
    if [ -t 2 ]; then
        curl --proto '=https' --proto-redir '=https' -fL --progress-bar --retry 2 --connect-timeout 15 "$@"
    else
        fetch "$@"
    fi
}
status() { printf '%s\n' "$*" >&2; }

case "${1:-}" in
    "") ;;
    --version) [ "$#" -eq 2 ] || fail "Usage: install.sh [--version X.Y.Z]"; version=$2 ;;
    *) fail "Usage: install.sh [--version X.Y.Z]" ;;
esac

case "$(uname -s):$(uname -m)" in
    Darwin:arm64|Darwin:aarch64) asset=tuki-aarch64-apple-darwin.tar.gz ;;
    Darwin:x86_64) asset=tuki-x86_64-apple-darwin.tar.gz ;;
    Linux:aarch64|Linux:arm64) asset=tuki-aarch64-unknown-linux-gnu.tar.gz ;;
    Linux:x86_64) asset=tuki-x86_64-unknown-linux-gnu.tar.gz ;;
    *) fail "No official Tuki release for this platform" ;;
esac

if [ -z "$version" ]; then
    status "Finding the latest Tuki release..."
    url=$(fetch -o /dev/null -w '%{url_effective}' "$repo/releases/latest")
    case "$url" in "$repo/releases/tag/v"*) version=${url##*/v} ;; *) fail "No published Tuki release" ;; esac
fi
[ "$(printf '%s' "$version" | wc -l | tr -d ' ')" = 0 ] || fail "Expected version X.Y.Z"
printf '%s\n' "$version" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || fail "Expected version X.Y.Z"
base="$repo/releases/download/v$version"

mkdir -p "$prefix/bin"
stage=$(mktemp -d "$prefix/bin/.tuki-install.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
status "Downloading Tuki $version ($asset)..."
fetch -o "$stage/SHA256SUMS" "$base/SHA256SUMS"
download -o "$stage/$asset" "$base/$asset"
status "Verifying SHA-256 checksum..."
expected=$(awk -v asset="$asset" '$2 == asset { hash=$1; n++ } END { if (n != 1) exit 1; print hash }' "$stage/SHA256SUMS") || fail "Missing or duplicate release checksum"
printf '%s\n' "$expected" | grep -Eq '^[a-fA-F0-9]{64}$' || fail "Missing or invalid release checksum"
if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$stage/$asset" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 "$stage/$asset" | awk '{print $1}')
else
    fail "sha256sum or shasum is required"
fi
[ "$actual" = "$(printf '%s' "$expected" | tr 'A-F' 'a-f')" ] || fail "SHA-256 verification failed"
status "Installing Tuki to $prefix/bin/tuki..."
tar -xOzf "$stage/$asset" tuki > "$stage/tuki"
chmod 755 "$stage/tuki"
[ "$("$stage/tuki" --version)" = "tuki $version" ] || fail "Downloaded executable failed the version check"
mv -f "$stage/tuki" "$prefix/bin/tuki"
printf 'Installed Tuki %s to %s\n' "$version" "$prefix/bin/tuki"
case ":$PATH:" in
    *":$prefix/bin:"*) ;;
    *) printf 'Add %s to PATH in your shell configuration.\n' "$prefix/bin" ;;
esac
