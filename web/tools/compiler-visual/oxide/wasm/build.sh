#!/usr/bin/env bash
# Stage the experimental compiler outside LibrePaper and build its browser ABI.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
trial=${1:?Usage: bash build.sh EMPTY_DIRECTORY [--stage-only]}
mkdir -p "$trial"
trial=$(cd "$trial" && pwd)
[[ -z $(ls -A "$trial") ]] || { echo "Expected empty scratch directory: $trial" >&2; exit 1; }
ref="$here/../oxide.ref"

# Local Git repositories can supply the exact pinned trees without a fetch.
stage() {
  local source=$1 revision=$2 dest=$3
  if [[ -d "$source" ]]; then
    mkdir "$dest"
    git -C "$source" archive "$revision" | tar -x -C "$dest"
  else
    git init -q "$dest"
    git -C "$dest" fetch --depth 1 "$source" "$revision"
    git -C "$dest" checkout -q --detach "$revision"
  fi
}

stage "${WASM_LATEX:-https://github.com/LibrePaper/wasm-latex.git}" \
  551da9a80a43bb056a598a59a0bffd8828a0ffa0 "$trial/src"
stage "${OXIDE:-$(sed -n 's/^repository=//p' "$ref")}" \
  "$(sed -n 's/^commit=//p' "$ref")" "$trial/latexml-oxide"
mkdir "$trial/latexml-provenance" "$trial/dist"
cp -R "$here/../latexml-provenance/src" "$trial/latexml-provenance/"
cp "$here/Cargo.wasm.toml" "$trial/latexml-provenance/Cargo.toml"
(cd "$trial" && git apply --no-index -p5 "$here/warm-origins.patch")
(cd "$trial/src" && git apply --no-index "$here/wasm-latex.patch")

# Reuse the wrapper's pinned SDK, kernel generation, C dependencies and linker.
# The source is already staged. Omit the production checkout and release receipt.
cd "$trial/src/wasm-build"
sed -i '
  /^# Keep the compiler channel/,/^# source itself/d
  s/nightly-2026-08-02/1.100.1/g
' Dockerfile.latexml
sed -i '
  /^# Docker cache volumes/,/^git -C .* diff --quiet HEAD --/d
  # The engine otherwise silently embeds empty stubs when dumps are absent.
  /^# libxml\/libxslt/i test -s "$SOURCE"/resources/dumps/plain.*.dump.txt
  /^# libxml\/libxslt/i test -s "$SOURCE"/resources/dumps/latex.*.dump.txt
  s/_sources_len,_status/_sources_len,_status,_provenance_ptr,_provenance_len/
  s|Map=$DIST/latexml.map|Map=/tmp/latexml.map|
  s/latexml\.worker\.js/latexml-worker.js/g
  /^# Keep the generated source inputs/,$d
' build-latexml.sh

if [[ ${2:-} == --stage-only ]]; then exit 0; fi
image=$(docker build -q -f Dockerfile.latexml ..)
docker run --rm \
  -v "$trial/latexml-oxide:/compiler:ro" \
  -v "$trial/latexml-provenance:/latexml-provenance:ro" \
  -v "$trial/dist:/dist" -e LATEXML_DIST_DIR=/dist \
  -e RUSTUP_TOOLCHAIN=1.100.1 \
  -e CARGO_PROFILE_RELEASE_OPT_LEVEL=2 \
  -e CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
  -e CARGO_PROFILE_RELEASE_LTO=false \
  "$image" bash -ec 'cp -R /compiler /latexml-oxide && bash /src/wasm-build/build-latexml.sh'
printf 'LP_OXIDE_WASM=%q\n' "$trial/dist"
