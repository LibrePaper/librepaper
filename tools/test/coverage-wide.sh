#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

exec node "$(dirname -- "${BASH_SOURCE[0]}")/coverage-wide.mjs" "$@"
