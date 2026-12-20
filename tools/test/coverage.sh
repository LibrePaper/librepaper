#!/usr/bin/env bash
# Rust totals include inline test code in the instrumented harness.
# Run focused workspace coverage with installed web dependencies. Include Rust
# coverage by installing llvm-tools-preview for the active toolchain.
set -euo pipefail
export LC_ALL=C

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

web_only=false
if [[ ${1:-} == --web-only ]]; then
  web_only=true
  shift
fi
[[ $# -eq 1 && -n $1 ]] || fail "Usage: $0 [--web-only] OUTPUT_DIRECTORY"
mkdir -p -- "$1"
output=$(mktemp -d "$(cd -- "$1" && pwd -P)/coverage.XXXXXXXX")
printf 'Coverage output: %s\n' "$output"
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

modules=(project-session document-session editor-controller edit-transactions edit-history offline-persistence)
(
  cd web
  includes=()
  tests=(tests/unit/workspace-trace.mjs)
  for module in "${modules[@]}"; do
    includes+=("--test-coverage-include=src/lib/$module.js")
    tests+=("tests/unit/$module.mjs")
  done
  for test_file in "${tests[@]}"; do
    [[ -s $test_file ]] || fail "Missing or empty workspace test: $test_file"
  done
  LIBREPAPER_WEB_COVERAGE="$output/web-coverage.json" \
    LIBREPAPER_WEB_TESTS="$output/web-counts.json" \
    node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs \
      --experimental-test-coverage --test-reporter=../tools/test/coverage-wide.mjs \
      "${includes[@]}" --test "${tests[@]}"
) | tee "$output/web.txt"

node tools/test/coverage-ratchet.mjs "$output/web-coverage.json" "$output/web-counts.json"

if [[ $web_only == true ]]; then
  exit 0
fi

host=$(rustc -vV | sed -n 's/^host: //p')
[[ -n $host ]] || fail "Could not determine the active Rust toolchain host"
llvm="$(rustc --print sysroot)/lib/rustlib/$host/bin"
[[ -x $llvm/llvm-profdata && -x $llvm/llvm-cov ]] ||
  fail "Install llvm-tools-preview for the active Rust toolchain with rustup component add llvm-tools-preview"

# Apply instrumentation only to the document crate's unit-test harness.
cargo rustc -p librepaper-document --profile test --lib --message-format=json \
  -- -C instrument-coverage > "$output/cargo.jsonl"
binary=$(node --input-type=module - "$output/cargo.jsonl" <<'JS'
import { readFileSync } from 'node:fs';

const messages = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(JSON.parse);
const executables = messages.filter(message =>
  message.reason === 'compiler-artifact' &&
  message.target.name === 'librepaper_document' &&
  message.profile.test &&
  message.executable
);
if (executables.length !== 1) {
  throw new Error('Expected exactly one document unit-test executable');
}
console.log(executables[0].executable);
JS
)
[[ -x $binary ]] || fail "Document unit-test executable is missing"
LLVM_PROFILE_FILE="$output/document-%p.profraw" "$binary" | tee "$output/rust-tests.txt"
grep -Eq '^test result: ok\. [1-9][0-9]* passed' "$output/rust-tests.txt" ||
  fail "No document unit tests passed"

shopt -s nullglob
profiles=("$output"/document-*.profraw)
(( ${#profiles[@]} > 0 )) || fail "No raw Rust coverage profiles produced"
"$llvm/llvm-profdata" merge -sparse "${profiles[@]}" -o "$output/document.profdata"
"$llvm/llvm-cov" report "$binary" -instr-profile="$output/document.profdata" |
  tee "$output/rust.txt"
grep -Eq '^TOTAL[[:space:]]+[1-9][0-9]*[[:space:]]' "$output/rust.txt" ||
  fail "No Rust coverage regions reported"
