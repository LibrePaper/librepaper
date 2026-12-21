#!/usr/bin/env bash
set -euo pipefail
: "${OXIDE:?Set OXIDE to the local latexml-oxide fork}"
here=$(cd "$(dirname "$0")" && pwd)
revision=$(sed -n 's/^commit=//p' "$here/oxide.ref")
[[ $revision =~ ^[0-9a-f]{40}$ ]]
root=${OXIDE_BUILD_ROOT:-/dev/shm/lp-provenance-v1}
mkdir -p "$root/$revision"
root=$(cd "$root" && pwd)
out="$root/$revision"
src=$(mktemp -d "$root/source.XXXXXXXX")
trap 'rm -rf -- "$src"' EXIT
mkdir "$src/oxide" "$src/latexml-provenance"
git -C "$OXIDE" archive "$revision" | tar -x -C "$src/oxide"
adapter="$here/latexml-provenance"
cp -R "$adapter"/{Cargo.toml,Cargo.lock,src} "$src/latexml-provenance/"
lock=$(sed -n 's/^lock_sha256=//p' "$here/oxide.ref")
printf '%s  %s\n' "$lock" "$src/latexml-provenance/Cargo.lock" | sha256sum --check --status
export CARGO_TARGET_DIR="$out/target"
export CARGO_PROFILE_BENCH_OPT_LEVEL=1 CARGO_PROFILE_BENCH_LTO=false
export CARGO_PROFILE_BENCH_DEBUG=0 CARGO_PROFILE_BENCH_CODEGEN_UNITS=64
(
  # Use the compiler's toolchain and Cargo environment with the adapter's own lock.
  cd "$src/oxide"
  flags=(--locked --offline --profile bench --jobs 5 --manifest-path ../latexml-provenance/Cargo.toml)
  cargo build "${flags[@]}" --bin text_provenance
)
install -m755 "$CARGO_TARGET_DIR/release/text_provenance" "$src/text_provenance"
digest=$(sha256sum "$src/text_provenance" | cut -d' ' -f1)
adapter_digest=$(
  cd "$src/latexml-provenance"
  LC_ALL=C sha256sum Cargo.toml Cargo.lock src/*.rs | sha256sum | cut -d' ' -f1
)
cat "$here/oxide.ref" > "$src/receipt"
printf 'adapter_sha256=%s\nsha256=%s\n' "$adapter_digest" "$digest" >> "$src/receipt"
mv -f "$src/text_provenance" "$out/text_provenance"
mv -f "$src/receipt" "$out/receipt"
printf '%s\n' "$out/text_provenance"
