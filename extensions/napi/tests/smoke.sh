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

# A compiled executable extracts the embedded addon, so it runs without the original.
"$binary" compile "$tmp/smoke.cjs" --output "$tmp/compiled/smoke"
rm "$tmp/addon.node"
(cd "$tmp/compiled" && ./smoke) | tee "$tmp/compiled-output.log"
grep -Fxq "Node-API smoke passed" "$tmp/compiled-output.log"

# Compile against actual Node/libuv headers, not Tuki-specific declarations.
cp "$fixtures/uv-smoke.cjs" "$tmp/"
case "$(uname -s)" in
    Darwin) cc -std=c11 -D_DARWIN_C_SOURCE -pthread -bundle -undefined dynamic_lookup -I "$headers" "$fixtures/uv-addon.c" -o "$tmp/uv-addon.node" ;;
    Linux) cc -std=c11 -D_GNU_SOURCE -pthread -shared -fPIC -I "$headers" "$fixtures/uv-addon.c" -o "$tmp/uv-addon.node" ;;
esac
"$binary" "$tmp/uv-smoke.cjs" | tee "$tmp/uv-output.log"
grep -Fxq "libuv smoke passed" "$tmp/uv-output.log"
[[ "$(grep -Fxc "libuv cleanup passed" "$tmp/uv-output.log")" == 2 ]]
