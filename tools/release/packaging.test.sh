#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mock_bin="$tmp/bin"
mkdir -p "$mock_bin"
real_git="$(command -v git)"

cat > "$mock_bin/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
output=""
url=""
while (($#)); do
  case "$1" in
    -o) output="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
if [[ "$url" == *.sha256 ]]; then
  if [[ "${MOCK_BAD_CHECKSUM:-0}" == 1 ]]; then
    digest="0000000000000000000000000000000000000000000000000000000000000000"
  else
    digest="$MOCK_HASH"
  fi
  printf '%s *%s\n' "$digest" "${url##*/}" > "$output"
else
  printf '%s' "$MOCK_ARCHIVE_CONTENT" > "$output"
fi
CURL

cat > "$mock_bin/git" <<'GIT'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  clone)
    mkdir -p "$3"
    if [[ "${MOCK_SEED_FORMULA:-0}" == 1 ]]; then
      mkdir -p "$3/Formula"
      touch "$3/Formula/librepaper.rb"
    fi
    touch "$MOCK_GIT_CLONED"
    ;;
  rm)
    mkdir -p "$MOCK_CAPTURE_DIR"
    touch "$MOCK_CAPTURE_DIR/removed-$(basename "${@: -1}")"
    ;;
  add)
    for path in "${@:2}"; do
      destination="$MOCK_CAPTURE_DIR/$path"
      mkdir -p "$(dirname "$destination")"
      cp "$path" "$destination"
    done
    ;;
  diff)
    exit "${MOCK_DIFF_STATUS:-1}"
    ;;
  config)
    ;;
  commit)
    printf '%s\n' "$*" >> "$MOCK_GIT_COMMITS"
    ;;
  fetch)
    ;;
  show)
    # "<tag>:tools/sync-action/<file>"; action.yml carries the version pin.
    if [[ "${2##*/}" == action.yml ]]; then
      printf 'inputs:\n  version:\n    required: false\n    default: %s\n  branch:\n    default: main\n' "${MOCK_ACTION_PIN:-v1.2.3}"
    else
      printf 'fixture %s\n' "${2##*/}"
    fi
    ;;
  tag)
    if [[ "$2" == -l ]]; then
      printf '%s' "${MOCK_ACTION_TAGS:-}"
    else
      printf '%s\n' "$*" >> "$MOCK_GIT_TAGS"
    fi
    ;;
  push)
    printf '%s\n' "$*" >> "$MOCK_GIT_PUSHED"
    ;;
  *)
    echo "unexpected git command: $*" >&2
    exit 1
    ;;
esac
GIT
chmod +x "$mock_bin/curl" "$mock_bin/git"

export PATH="$mock_bin:$PATH"
export MOCK_ARCHIVE_CONTENT='offline release archive fixture'
export MOCK_HASH="$(printf '%s' "$MOCK_ARCHIVE_CONTENT" | sha256sum | awk '{print $1}')"
export HOMEBREW_TAP_GITHUB_TOKEN=test-token
export SCOOP_BUCKET_GITHUB_TOKEN=test-token
export SYNC_ACTION_GITHUB_TOKEN=test-token

fail() {
  echo "$*" >&2
  exit 1
}

reset_mock() {
  rm -f "$tmp/cloned" "$tmp/pushed" "$tmp/commits" "$tmp/tags"
  rm -rf "$tmp/capture"
  export MOCK_GIT_CLONED="$tmp/cloned"
  export MOCK_GIT_PUSHED="$tmp/pushed"
  export MOCK_GIT_COMMITS="$tmp/commits"
  export MOCK_GIT_TAGS="$tmp/tags"
  export MOCK_DIFF_STATUS=1
  export MOCK_ACTION_PIN=v1.2.3
  export MOCK_ACTION_TAGS=$'v1.0.0\nv1.2.0\nv1.1.0\n'
  export MOCK_CAPTURE_DIR="$tmp/capture"
  export MOCK_BAD_CHECKSUM=0
}

reset_mock
if LIBREPAPER_RELEASE_TAG=v1.2.3-rc.1 bash "$root/tools/release/update-homebrew-tap.sh" >/dev/null 2>&1; then
  fail 'Homebrew updater accepted a prerelease tag'
fi
[[ ! -e "$tmp/cloned" ]] || fail 'invalid tag reached git clone'

reset_mock
export MOCK_BAD_CHECKSUM=1
if LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-scoop-bucket.sh" >/dev/null 2>&1; then
  fail 'Scoop updater accepted a mismatched checksum'
fi
[[ ! -e "$tmp/cloned" ]] || fail 'checksum failure reached git clone'

reset_mock
MOCK_SEED_FORMULA=1 LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-homebrew-tap.sh" >/dev/null
[[ ! -e "$tmp/capture/Formula/librepaper.rb" ]] || fail 'Homebrew formula was generated'
[[ -e "$tmp/capture/removed-librepaper.rb" ]] || fail 'old Homebrew formula was not removed'
[[ -f "$tmp/capture/Casks/librepaper.rb" ]] || fail 'Homebrew cask was not generated'
grep -Fq 'app "LibrePaper.app"' "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing app stanza'
grep -Fq 'Contents/MacOS/librepaper-desktop"' "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing desktop binary stanza'
grep -Fq 'Contents/MacOS/librepaper"' "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing CLI binary stanza'
grep -Fq 'auto_updates true' "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing auto_updates stanza'
grep -Fq "sha256 \"$MOCK_HASH\"" "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing verified DMG hash'
grep -Fq 'LibrePaper_#{version}_universal.dmg' "$tmp/capture/Casks/librepaper.rb" || fail 'cask missing DMG url'
grep -Fq 'version "1.2.3"' "$tmp/capture/Casks/librepaper.rb" || fail 'cask has wrong version'
[[ -e "$tmp/pushed" ]] || fail 'Homebrew cask was not pushed'

reset_mock
LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-scoop-bucket.sh" >/dev/null
[[ -f "$tmp/capture/bucket/librepaper.json" ]] || fail 'Scoop manifest was not generated'
grep -Fq '"version": "1.2.3"' "$tmp/capture/bucket/librepaper.json" || fail 'manifest has wrong version'
grep -Fq '"license": "MIT"' "$tmp/capture/bucket/librepaper.json" || fail 'manifest missing MIT license metadata'
grep -Fq 'LibrePaper_1.2.3_x64-portable.zip' "$tmp/capture/bucket/librepaper.json" || fail 'manifest missing the portable desktop zip'
grep -Fq '"shortcuts": [["librepaper-desktop.exe", "LibrePaper"]]' "$tmp/capture/bucket/librepaper.json" || fail 'manifest missing the Start menu shortcut'
grep -Fq '"bin": ["librepaper.exe", "librepaper-desktop.exe"]' "$tmp/capture/bucket/librepaper.json" || fail 'manifest does not put both programs on PATH'
grep -Fq 'LibrePaper_$version_x64-portable.zip' "$tmp/capture/bucket/librepaper.json" || fail 'manifest autoupdate missing the portable desktop zip'
grep -Fq "\"hash\": \"$MOCK_HASH\"" "$tmp/capture/bucket/librepaper.json" || fail 'manifest missing verified archive hash'
[[ -e "$tmp/pushed" ]] || fail 'Scoop manifest was not pushed'

reset_mock
if LIBREPAPER_RELEASE_TAG=v1.2.3-rc.1 bash "$root/tools/release/update-sync-action.sh" >/dev/null 2>&1; then
  fail 'sync-action updater accepted a prerelease tag'
fi
[[ ! -e "$tmp/cloned" ]] || fail 'invalid sync-action tag reached git clone'

reset_mock
export MOCK_ACTION_PIN=v1.2.2
if LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-sync-action.sh" >/dev/null 2>&1; then
  fail 'sync-action updater accepted a stale version pin'
fi
[[ ! -e "$tmp/cloned" ]] || fail 'stale version pin reached git clone'

reset_mock
LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-sync-action.sh" >/dev/null
for file in action.yml sync.sh workflow.yml README.md; do
  [[ -f "$tmp/capture/$file" ]] || fail "sync-action file $file was not added"
done
grep -Fq 'Sync from LibrePaper/librepaper v1.2.3' "$tmp/commits" || fail 'sync-action commit message is wrong'
grep -Fxq 'tag v1.3.0' "$tmp/tags" || fail 'sync-action did not tag the next minor'
grep -Fxq 'push origin HEAD:main refs/tags/v1.3.0' "$tmp/pushed" || fail 'sync-action did not push main and the new tag'
grep -Fxq 'push --force origin refs/tags/v1' "$tmp/pushed" || fail 'sync-action did not force-push v1'

reset_mock
export MOCK_DIFF_STATUS=0
LIBREPAPER_RELEASE_TAG=v1.2.3 bash "$root/tools/release/update-sync-action.sh" >/dev/null
[[ ! -e "$tmp/pushed" ]] || fail 'unchanged sync-action was pushed'
[[ ! -e "$tmp/tags" ]] || fail 'unchanged sync-action was tagged'

# A release kit uses committed bytes even when the checkout has dirty config
# and untracked credentials. It pins the release tag in its image references.
kit_source="$tmp/deploy-source"
kit_output="$tmp/deploy-output"
mkdir -p "$kit_source/deploy/caddy" "$kit_output"
for file in compose.yaml compose.managed-db.yaml librepaper.toml README.md manage; do
  printf 'committed fixture %s\n' "$file" > "$kit_source/deploy/$file"
done
cp "$root/deploy/manage" "$kit_source/deploy/manage"
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v0.0.21\n  backup:\n    image: ghcr.io/librepaper/librepaper-backup:v0.0.21\n' > "$kit_source/deploy/compose.yaml"
printf 'committed caddy\n' > "$kit_source/deploy/caddy/Caddyfile"
printf '# Backups are disabled until an operator configures them.\n' > "$kit_source/deploy/resticprofile.toml"
printf 'committed init\n' > "$kit_source/deploy/postgres-init.sql"
"$real_git" -C "$kit_source" init -q
"$real_git" -C "$kit_source" config user.name Fixture
"$real_git" -C "$kit_source" config user.email fixture@example.invalid
"$real_git" -C "$kit_source" add deploy
"$real_git" -C "$kit_source" commit -qm 'release deployment files'
kit_commit=$("$real_git" -C "$kit_source" rev-parse HEAD)
app_digest="sha256:$(printf 'a%.0s' $(seq 1 64))"
backup_digest="sha256:$(printf 'b%.0s' $(seq 1 64))"

# deploy/ is the download: any committed file under it ships.
printf 'shipped\n' > "$kit_source/deploy/extra"
"$real_git" -C "$kit_source" add deploy/extra
"$real_git" -C "$kit_source" commit -qm 'commit another file under deploy'
extra_commit=$("$real_git" -C "$kit_source" rev-parse HEAD)

# Dirty files should not be included in archive
printf 'dirty attacker config\n' > "$kit_source/deploy/librepaper.toml"
printf 'operator secret\n' > "$kit_source/deploy/.env"
printf 'untracked secret\n' > "$kit_source/deploy/leaked-backup.txt"

# Test with the first commit (clean files, no extra file yet)
PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$kit_output" "$kit_commit" "$app_digest" "$backup_digest"
kit_archive="$kit_output/librepaper-deploy.tar.gz"
kit_extract="$tmp/deploy-extracted"
mkdir "$kit_extract"
tar -C "$kit_extract" -xzf "$kit_archive"

# Verify top directory is librepaper/ with mode 700
[[ -d "$kit_extract/librepaper" ]] || fail 'archive did not extract to librepaper/ directory'
top_mode=$(stat -c '%a' "$kit_extract/librepaper" 2>/dev/null || stat -f '%OLp' "$kit_extract/librepaper" | tail -c 4)
[[ "$top_mode" == "0700" || "$top_mode" == "700" ]] || fail "librepaper/ directory has mode $top_mode, expected 0700"

# Verify no .sha256 file
[[ ! -e "$kit_output/librepaper-deploy.tar.gz.sha256" ]] || fail 'archive generated .sha256 file'

# Verify committed fixture was included, not dirty version
[[ "$(cat "$kit_extract/librepaper/librepaper.toml")" == 'committed fixture librepaper.toml' ]] || fail 'deploy kit used dirty config instead of committed release bytes'

# Verify image tags were rewritten to the release tag
compose_content=$(cat "$kit_extract/librepaper/compose.yaml")
[[ "$compose_content" == *'ghcr.io/librepaper/librepaper:v1.2.3'* ]] || fail 'deploy kit did not rewrite app image tag'
[[ "$compose_content" == *'ghcr.io/librepaper/librepaper-backup:v1.2.3'* ]] || fail 'deploy kit did not rewrite backup image tag'
[[ "$compose_content" != *'v0.0.21'* ]] || fail 'deploy kit did not replace original version tag'

# Verify both images are pinned by the digests passed to the packager
[[ "$compose_content" == *"ghcr.io/librepaper/librepaper:v1.2.3@$app_digest"* ]] || fail 'deploy kit did not pin the app image digest'
[[ "$compose_content" == *"ghcr.io/librepaper/librepaper-backup:v1.2.3@$backup_digest"* ]] || fail 'deploy kit did not pin the backup image digest'

# The manage helper ships and stays executable
[[ -x "$kit_extract/librepaper/manage" ]] || fail 'archive lost the manage helper or its executable bit'

# The real helper reads the version past the digest. The fixture's manage is a stub.
manage_dir="$tmp/manage-version"
mkdir -p "$manage_dir"
cp "$root/deploy/manage" "$manage_dir/manage"
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v1.2.3@%s\n' "$app_digest" > "$manage_dir/compose.yaml"
[[ "$(bash "$manage_dir/manage" version)" == v1.2.3 ]] || fail 'manage version did not strip the image digest'

# The installed helper hands the upgrade to the kit's helper, run from the
# install directory, when the two differ. An identical helper carries on.
boot_dir="$tmp/manage-bootstrap"
mkdir -p "$boot_dir/install" "$boot_dir/kit/librepaper"
cp "$root/deploy/manage" "$boot_dir/install/manage"
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v1.2.2\n' > "$boot_dir/install/compose.yaml"
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v1.2.3@%s\n' "$app_digest" > "$boot_dir/kit/librepaper/compose.yaml"
printf '#!/usr/bin/env bash\necho "kit helper in $(pwd -P): $*"\n' > "$boot_dir/kit/librepaper/manage"
tar -C "$boot_dir/kit" -czf "$boot_dir/kit.tar.gz" librepaper
install_real="$(cd "$boot_dir/install" && pwd -P)"
boot_out="$(cd "$boot_dir/install" && LIBREPAPER_KIT="$boot_dir/kit.tar.gz" bash ./manage upgrade v1.2.3 2>&1)" || fail "manage upgrade did not hand over to the kit's helper: $boot_out"
[[ "$boot_out" == *"kit helper in $install_real: upgrade v1.2.3"* ]] || fail "the kit's helper did not run from the install directory: $boot_out"
[[ -z "$(ls "$boot_dir/install"/.manage.kit.* 2>/dev/null)" ]] || fail 'the temporary kit helper was left behind'
# A differing helper must not run before the installed helper checks the kit.
boot_out="$(cd "$boot_dir/install" && LIBREPAPER_KIT="$boot_dir/kit.tar.gz" bash ./manage upgrade v9.9.9 2>&1)" && fail 'differing helper bypassed the requested version guard'
[[ "$boot_out" == *"the kit pins v1.2.3, not v9.9.9"* ]] || fail "missing version mismatch diagnostic: $boot_out"
[[ "$boot_out" != *"kit helper in"* ]] || fail 'mismatched kit helper ran'
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v1.2.4\n' > "$boot_dir/install/compose.yaml"
boot_out="$(cd "$boot_dir/install" && LIBREPAPER_KIT="$boot_dir/kit.tar.gz" bash ./manage upgrade 2>&1)" && fail 'differing helper bypassed downgrade guard'
[[ "$boot_out" == *"older than the current v1.2.4"* ]] || fail "missing downgrade diagnostic: $boot_out"
[[ "$boot_out" != *"kit helper in"* ]] || fail 'older kit helper ran'
printf 'services:\n  librepaper:\n    image: ghcr.io/librepaper/librepaper:v1.2.2\n' > "$boot_dir/install/compose.yaml"
cp "$root/deploy/manage" "$boot_dir/kit/librepaper/manage"
tar -C "$boot_dir/kit" -czf "$boot_dir/kit.tar.gz" librepaper
boot_out="$(cd "$boot_dir/install" && LIBREPAPER_KIT="$boot_dir/kit.tar.gz" bash ./manage upgrade v9.9.9 2>&1)" && fail 'manage upgrade accepted a kit that pins another version'
[[ "$boot_out" == *"the kit pins v1.2.3, not v9.9.9"* ]] || fail "an identical helper did not carry on with the upgrade itself: $boot_out"
[[ "$boot_out" != *"Running the release kit's helper"* ]] || fail 'an identical helper was handed over to'

# Verify untracked files are not included
[[ ! -e "$kit_extract/librepaper/leaked-backup.txt" ]] || fail 'archive included untracked file'

# The init script sits at the top of the kit; no old subdirectory, no build files
[[ "$(cat "$kit_extract/librepaper/postgres-init.sql")" == 'committed init' ]] || fail 'archive lost postgres-init.sql'
[[ ! -e "$kit_extract/librepaper/postgres" && ! -e "$kit_extract/librepaper/Dockerfile" && ! -e "$kit_extract/librepaper/backup" ]] || fail 'archive carried old layout paths'
[[ ! -e "$kit_extract/librepaper/extra" ]] || fail 'first commit archive has a file committed later'

# A file committed under deploy/ ships
extra_output="$tmp/deploy-output-extra"
extra_extract="$tmp/deploy-extracted-extra"
mkdir "$extra_output" "$extra_extract"
PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$extra_output" "$extra_commit" "$app_digest" "$backup_digest"
tar -C "$extra_extract" -xzf "$extra_output/librepaper-deploy.tar.gz"
[[ "$(cat "$extra_extract/librepaper/extra")" == shipped ]] || fail 'a file committed under deploy/ did not ship'

# Reject prerelease tags
if PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3-rc.1 "$kit_source" "$kit_output" "$kit_commit" "$app_digest" "$backup_digest" >/dev/null 2>&1; then
  fail 'deploy kit accepted a prerelease tag'
fi

# Reject image references that are not sha256 manifest digests
if PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$kit_output" "$kit_commit" "${app_digest#sha256:}" "$backup_digest" >/dev/null 2>&1; then
  fail 'deploy kit accepted an app digest without the sha256: prefix'
fi
if PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$kit_output" "$kit_commit" "$app_digest" "sha256:abc" >/dev/null 2>&1; then
  fail 'deploy kit accepted a short backup digest'
fi

# A release commit whose helper cannot read a digest pin is refused.
printf '#!/usr/bin/env bash\necho sha256hex\n' > "$kit_source/deploy/manage"
"$real_git" -C "$kit_source" add deploy/manage
"$real_git" -C "$kit_source" commit -qm 'helper that reads the digest as the version'
bad_helper_commit=$("$real_git" -C "$kit_source" rev-parse HEAD)
if PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$kit_output" "$bad_helper_commit" "$app_digest" "$backup_digest" >/dev/null 2>&1; then
  fail 'deploy kit accepted a release commit whose helper cannot read a digest pin'
fi
cp "$root/deploy/manage" "$kit_source/deploy/manage"
"$real_git" -C "$kit_source" add deploy/manage
"$real_git" -C "$kit_source" commit -qm 'restore the real helper'

# Reject enabled resticprofile.toml
printf '[resticprofile]\nrepository = "s3://private-bucket"\n' > "$kit_source/deploy/resticprofile.toml"
"$real_git" -C "$kit_source" add deploy/resticprofile.toml
"$real_git" -C "$kit_source" commit -qm 'enable restic credentials in committed profile'
enabled_restic_commit=$("$real_git" -C "$kit_source" rev-parse HEAD)
if PATH="${real_git%/*}:$PATH" bash "$root/tools/release/package-deploy-kit.sh" v1.2.3 "$kit_source" "$kit_output" "$enabled_restic_commit" "$app_digest" "$backup_digest" >/dev/null 2>&1; then
  fail 'deploy kit accepted an enabled restic profile'
fi

node "$root/tools/release/updater-manifest.test.mjs"

echo 'release packaging mocks passed'
