#!/usr/bin/env bash
# From web/, set LP_COMPILER_VISUAL to an absolute scratch directory and
# run bash tools/compiler-visual/build.sh before bun run build.
# Requires sibling renderer clones, cached Cargo dependencies and Rust
# 1.99.1 with the wasm32-unknown-unknown target. Override paths below.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
siblings=$(cd "$here/../../../.." && pwd)
root=${LP_COMPILER_VISUAL:?Set LP_COMPILER_VISUAL to an absolute output directory}
[[ $root == /* ]] || { echo 'LP_COMPILER_VISUAL must be an absolute path' >&2; exit 1; }
mkdir -p "$root"
scratch=$(mktemp -d "$root/sources.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
export CARGO_TARGET_DIR="$root/target" CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0

build_probe() (
  local name=$1 repo=$2 tag=$3
  mkdir "$scratch/$name"
  git -C "$repo" archive "refs/tags/$tag" | tar -x -C "$scratch/$name"
  cd "$scratch/$name"
  git apply "$here/$name/observer.patch"
  if [[ $name == typst ]]; then
    git apply "$here/typst/persistent.patch"
  fi
  mkdir -p src/bin
  cat "$here/$name/driver.rs" "$here/wasm-probe.rs" > "src/bin/$name-probe.rs"
  cargo +"${WASM_TOOLCHAIN:-1.99.1}" build --locked --offline --bin "$name-probe" \
    --target wasm32-unknown-unknown --jobs 4
  install -m644 "$CARGO_TARGET_DIR/wasm32-unknown-unknown/debug/$name-probe.wasm" "$root/"
)

case "${1:-all}" in
  all|typst|markdown|citations) ;;
  *) echo 'usage: bash build.sh [all|typst|markdown|citations]' >&2; exit 2 ;;
esac
if [[ ${1:-all} == all || $1 == markdown ]]; then
  build_probe markdown "${WASM_MARKDOWN:-$siblings/wasm-markdown}" v0.6.0
fi
if [[ ${1:-all} == all || $1 == typst ]]; then
  build_probe typst "${WASM_TYPST:-$siblings/wasm-typst}" v0.7.0
fi
if [[ ${1:-all} == all || $1 == citations ]]; then
  build_probe citations "${WASM_BIBLIOGRAPHY:-$siblings/wasm-bibliography}" v0.2.3
fi
