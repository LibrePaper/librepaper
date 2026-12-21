#!/usr/bin/env bash
# From web/, run bash tools/compiler-visual/build.sh with Rust 1.99.1
# and the wasm32-unknown-unknown target. See README.md for overrides.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/stage.sh"
root=${LP_COMPILER_VISUAL:-$here/../../wasm/compiler-visual}
[[ $root == /* ]] || { echo 'LP_COMPILER_VISUAL must be an absolute path' >&2; exit 1; }
mkdir -p "$root"
# Keep Cargo projects outside LibrePaper's workspace and build intermediates
# out of the browser assets directory.
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export CARGO_TARGET_DIR="${LP_VISUAL_TARGET_DIR:-$scratch/target}" CARGO_INCREMENTAL=0

build_probe() (
  local name=$1 repo=$2 revision=$3
  stage "$repo" "$revision" "$scratch/$name"
  cd "$scratch/$name"
  git apply --no-index "$here/$name/observer.patch"
  if [[ $name == org ]]; then
    # One cdylib provides both the syntax tree and the renderer ABI.
    cargo +"${WASM_TOOLCHAIN:-1.99.1}" build --release --locked --lib --target wasm32-unknown-unknown --jobs 4
    install -m644 "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/wasm_orgmode.wasm" "$root/org-probe.wasm"
    return
  fi
  if [[ $name == typst ]]; then
    git apply --no-index "$here/typst/persistent.patch"
  fi
  mkdir -p src/bin
  cat "$here/$name/driver.rs" "$here/wasm-probe.rs" > "src/bin/$name-probe.rs"
  cargo +"${WASM_TOOLCHAIN:-1.99.1}" build --release --locked --bin "$name-probe" \
    --target wasm32-unknown-unknown --jobs 4
  install -m644 "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/$name-probe.wasm" "$root/"
)

case "${1:-all}" in
  all|typst|markdown|citations|org) ;;
  *) echo 'usage: bash build.sh [all|typst|markdown|citations|org]' >&2; exit 2 ;;
esac
if [[ ${1:-all} == all || $1 == markdown ]]; then
  # wasm-markdown v0.6.0
  build_probe markdown "${WASM_MARKDOWN:-https://github.com/LibrePaper/wasm-markdown.git}" 72f75f6b2d37915403daaf3309c33b2733da1afe
fi
if [[ ${1:-all} == all || $1 == typst ]]; then
  # wasm-typst v0.7.0
  build_probe typst "${WASM_TYPST:-https://github.com/LibrePaper/wasm-typst.git}" 124f6c9b2cb75913f100596d5210d5aa82c490dd
fi
if [[ ${1:-all} == all || $1 == citations ]]; then
  # wasm-bibliography v0.2.3
  build_probe citations "${WASM_BIBLIOGRAPHY:-https://github.com/LibrePaper/wasm-bibliography.git}" cb05b250de0d4d7785e216bb701be9e2a242cfef
fi
if [[ ${1:-all} == all || $1 == org ]]; then
  # wasm-orgmode v0.2.6
  build_probe org "${WASM_ORG:-https://github.com/LibrePaper/wasm-orgmode.git}" 58c867a0fa6e8773552770dcda6b421303a5d854
fi
