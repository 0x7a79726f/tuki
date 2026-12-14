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

# Shell startup files are written only after a successful installation.
# Do not evaluate user-supplied paths as shell code.
shell_quote() {
    printf "'"
    printf '%s' "$1" | sed "s/'/'\\\\''/g"
    printf "'"
}

fish_quote() {
    printf "'"
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g"
    printf "'"
}

append_config() {
    config=$1
    line=$2
    if [ -f "$config" ] && grep -Fqx -- "$line" "$config"; then
        return 0
    fi
    if mkdir -p "$(dirname "$config")" &&
        printf '\n# Tuki\n%s\n' "$line" >> "$config"; then
        status "Updated $config"
        return 0
    fi
    status "Could not update $config"
    return 1
}

configure_path() {
    bin=$prefix/bin
    # Use an absolute directory, even for a relative TUKI_INSTALL override.
    bin=$(cd "$bin" && pwd -P) || return 1
    case ":$PATH:" in *":$bin:"*) return 0 ;; esac
    quoted=$(shell_quote "$bin")
    if [ "${TUKI_NO_MODIFY_PATH:-0}" = 1 ] || [ "${CI:-}" = true ] || [ "${GITHUB_ACTIONS:-}" = true ]; then
        status "Add Tuki to PATH with: export PATH=$quoted:\"\$PATH\""
        return 0
    fi
    # Newlines and colons cannot be represented safely as PATH entries.
    case "$bin" in
        *:*|*'
'*) status "Cannot configure PATH automatically for this installation directory."; return 1 ;;
    esac
    line="case \":\$PATH:\" in *:$quoted:*) ;; *) export PATH=$quoted:\"\$PATH\" ;; esac"
    case "${SHELL:-sh}" in
        bash|*/bash)
            rc=$HOME/.bashrc
            append_config "$rc" "$line" || return 1
            # Bash login shells read the first existing login startup file.
            if [ -f "$HOME/.bash_profile" ]; then login=$HOME/.bash_profile
            elif [ -f "$HOME/.bash_login" ]; then login=$HOME/.bash_login
            else login=$HOME/.profile
            fi
            append_config "$login" "$line" || return 1
            ;;
        zsh|*/zsh)
            rc=${ZDOTDIR:-$HOME}/.zshrc
            append_config "$rc" "$line" || return 1
            ;;
        fish|*/fish)
            rc=${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/tuki.fish
            append_config "$rc" "fish_add_path --path $(fish_quote "$bin")" || return 1
            status "To use Tuki in this terminal, run:"
            status "  source $(fish_quote "$rc")"
            return 0
            ;;
        sh|dash|ash|ksh|mksh|*/sh|*/dash|*/ash|*/ksh|*/mksh)
            rc=$HOME/.profile
            append_config "$rc" "$line" || return 1
            ;;
        *)
            status "To add Tuki to PATH, configure your shell to include $bin"
            return 0
            ;;
    esac
    status "Tuki will be available in new terminals. To use it now, run:"
    status "  . $(shell_quote "$rc")"
}

if ! configure_path; then
    status "Tuki is installed. Add $prefix/bin to PATH manually."
fi
