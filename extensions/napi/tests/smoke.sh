#!/usr/bin/env bash
set -euo pipefail

binary="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
headers="${2:-$(dirname "$(command -v node)")/../include/node}"
if [[ ! -f "$headers/node_api.h" ]]; then
    echo "Node-API headers not found; pass the Node include directory as argument 2" >&2
    exit 1
fi

fixtures="$(cd "$(dirname "$0")/fixtures" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp "$fixtures/smoke.cjs" "$tmp/"
case "$(uname -s)" in
    Darwin) cc -std=c11 -bundle -undefined dynamic_lookup -I "$headers" "$fixtures/addon.c" -o "$tmp/addon.node" ;;
    Linux) cc -std=c11 -shared -fPIC -I "$headers" "$fixtures/addon.c" -o "$tmp/addon.node" ;;
    *) echo "Unsupported native smoke platform" >&2; exit 1 ;;
esac
"$binary" "$tmp/smoke.cjs" | tee "$tmp/output.log"
grep -Fxq "Node-API smoke passed" "$tmp/output.log"
