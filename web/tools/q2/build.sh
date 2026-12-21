#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
if [[ "$(wasm-bindgen --version)" != "wasm-bindgen 0.2.114" ]]; then
    echo "Install wasm-bindgen-cli 0.2.114 and put its executable on PATH." >&2
    exit 1
fi

scratch=$(mktemp -d "${TMPDIR:-/tmp}/lp-q2-visual.XXXXXXXX")
archive="$scratch/q2-source.tar.gz"
if [[ -n "${Q2_SOURCE_ARCHIVE:-}" ]]; then
    cp -- "$Q2_SOURCE_ARCHIVE" "$archive"
else
    curl -fsSL https://codeload.github.com/quarto-dev/q2/tar.gz/refs/tags/v2.0.54 -o "$archive"
fi
echo "de2adebd79f46228412508310ffadea396754e2ea3e610958a8a215566a4ffa1  $archive" | sha256sum -c - >&2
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
printf '%s\n' "$PWD"
