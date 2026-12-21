#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
output=${Q2_OUTPUT_ROOT:-$here/../../wasm/q2}
mkdir -p "$output"
output=$(cd "$output" && pwd)
source_sha=$(tr -d '[:space:]' < "$here/source.sha256")
if [[ "$(wasm-bindgen --version)" != "wasm-bindgen 0.2.114" ]]; then
    echo "Install wasm-bindgen-cli 0.2.114 and put its executable on PATH." >&2
    exit 1
fi

scratch=$(mktemp -d "${TMPDIR:-/tmp}/lp-q2-visual.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
archive="$scratch/q2-source.tar.gz"
if [[ -n "${Q2_SOURCE_ARCHIVE:-}" ]]; then
    cp -- "$Q2_SOURCE_ARCHIVE" "$archive"
else
    curl -fsSL https://codeload.github.com/quarto-dev/q2/tar.gz/refs/tags/v2.0.54 -o "$archive"
fi
echo "$source_sha  $archive" | sha256sum -c - >&2
tar -xzf "$archive" -C "$scratch"

cd "$scratch/q2-2.0.54"
git apply "$here/q2-text-provenance.patch"
cd crates/wasm-quarto-hub-client
export CARGO_TARGET_DIR="$scratch/target"
export CC_wasm32_unknown_unknown="${CC_wasm32_unknown_unknown:-clang}"
export AR_wasm32_unknown_unknown="${AR_wasm32_unknown_unknown:-llvm-ar}"
export CFLAGS_wasm32_unknown_unknown="-isystem $PWD/wasm-sysroot -fno-builtin"
cargo build --locked --release --features text-provenance --target wasm32-unknown-unknown >&2
wasm-bindgen --target web --out-dir pkg \
    "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/wasm_quarto_hub_client.wasm" >&2

# Keep the deployment input in the conventional ignored directory.  The
# generated glue is checked below as well as at Vite staging time, so a stale
# or machine-specific package cannot silently enter a production build.
mkdir -p "$output/pkg"
install -m644 pkg/wasm_quarto_hub_client.js "$output/pkg/wasm_quarto_hub_client.js"
install -m644 pkg/wasm_quarto_hub_client_bg.wasm "$output/pkg/wasm_quarto_hub_client_bg.wasm"
patch_sha=$(sed 's/\r$//' "$here/q2-text-provenance.patch" | sha256sum | cut -d' ' -f1)
build_sha=$(sed 's/\r$//' "$here/build.sh" | sha256sum | cut -d' ' -f1)
js_sha=$(sha256sum "$output/pkg/wasm_quarto_hub_client.js" | cut -d' ' -f1)
wasm_sha=$(sha256sum "$output/pkg/wasm_quarto_hub_client_bg.wasm" | cut -d' ' -f1)
cat > "$output/q2-build-manifest.json" <<EOF
{"schema":1,"source_sha256":"$source_sha","patch_sha256":"$patch_sha","build_sha256":"$build_sha","outputs":{"wasm_quarto_hub_client.js":"$js_sha","wasm_quarto_hub_client_bg.wasm":"$wasm_sha"}}
EOF
printf '%s\n' "$output"
