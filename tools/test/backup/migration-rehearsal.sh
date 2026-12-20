#!/usr/bin/env bash
set -Eeuo pipefail

if (( $# != 4 )); then
  echo "usage: bash migration-rehearsal.sh <previous-librepaper> <previous-verifier> <current-librepaper> <current-verifier>" >&2
  exit 2
fi
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
previous=$(realpath -- "$1")
baseline=$(realpath -- "$2")
current=$(realpath -- "$3")
verifier=$(realpath -- "$4")
for executable in "$previous" "$baseline" "$current" "$verifier"; do
  [[ -f "$executable" && -x "$executable" ]] || { echo 'expected four local executables' >&2; exit 2; }
done
if cmp -s -- "$previous" "$current"; then
  echo 'expected distinct previous and current applications' >&2
  exit 2
fi
if cmp -s -- "$baseline" "$verifier"; then
  echo 'expected distinct previous and current verifiers' >&2
  exit 2
fi
fingerprint=()
if [[ -v LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT ]]; then
  if [[ ! "$LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT" =~ ^[0-9a-f]{64}$ ]]; then
    echo 'expected migration fingerprint must contain 64 lowercase hexadecimal characters' >&2
    exit 2
  fi
  fingerprint=("LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT=$LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT")
fi

work=$(mktemp -d /tmp/librepaper-migration-source.XXXXXX)
socket="$work/socket"
cluster="$work/postgres"
source_env=(env -i "PATH=$PATH" "HOME=$work" LC_ALL=C TMPDIR=/tmp "PGHOST=$socket" PGPORT=5432 PGUSER=qualifier)
started=false
cleanup() {
  status=$?
  if "$started" && ! "${source_env[@]}" pg_ctl -D "$cluster" -m immediate -w stop >/dev/null; then
    echo "source cluster shutdown failed, temporary files retained at $work" >&2
    exit 1
  fi
  rm -rf -- "$work"
  exit "$status"
}
trap cleanup EXIT
mkdir -m 700 "$socket" "$work/source-data"
cd -- "$work"
"${source_env[@]}" initdb -D "$cluster" -U qualifier --auth-local=trust --auth-host=reject --encoding=UTF8 >/dev/null
printf "\nlisten_addresses = ''\nunix_socket_directories = '%s'\n" "$socket" >> "$cluster/postgresql.conf"
"${source_env[@]}" pg_ctl -D "$cluster" -l "$work/postgres.log" -w start >/dev/null
started=true
"${source_env[@]}" createdb migration_source
source_url="postgresql:///migration_source?host=$socket&user=qualifier"
"${source_env[@]}" node "$scripts/fixture.mjs" "$previous" "$source_url" "$work/source-data" --migration
cat >"$work/source.toml" <<'TOML'
[storage]
directory = "source-data"
database_url = { env = "LIBREPAPER_SOURCE_URL" }
fsync = false
TOML
"${source_env[@]}" "LIBREPAPER_SOURCE_URL=$source_url" "$previous" admin backup \
  --config "$work/source.toml" --id migration-rehearsal "$work/backup"

# Two projects, each with two publication labels after its initial trim.
"${source_env[@]}" LIBREPAPER_EXPECTED_HEADS=2 LIBREPAPER_EXPECTED_LABELS=4 \
  LIBREPAPER_MIGRATION_SEED=314159 "LIBREPAPER_MIGRATION_BASELINE=$baseline" \
  "LIBREPAPER_HISTORY_VERIFIER=$verifier" "${fingerprint[@]}" \
  node "$scripts/historical.mjs" --sanitized-bundle "$work/backup" "$current"
