# Releasing

Releasing a version publishes downloadable artifacts. Deploying librepaper.org
is a separate operator step described in the private runbook
(`tools/deploy/runbook`).

## Release a version

1. Set the version with `tools/release/version X.Y.Z`. It updates
   `Cargo.toml`, the workspace entries in `Cargo.lock` and the image pins in
   `deploy/compose.yaml`; a test fails when the pins and the version differ.
   The release tag must be `vX.Y.Z`.
2. If a major left the six-month support window (see `docs/dev/protocol/local.md`), raise `OLDEST_MAJOR` in `crates/librepaper-companion/src/local/wire/mod.rs`, `desktop/src/wire.rs` and `crates/librepaper-companion/wire/OLDEST_MAJOR`, and delete its migration.
3. Run the checks described in [Building and testing](architecture/building.md),
   including `make check` and `tools/dev/db test`. If the release changes
   browser assets, publish them first; see [asset mirrors](dev/asset-mirrors.md).
   Commit and push the release commit, then confirm CI is green for it. The
   Release workflow builds on tag pushes but does not wait for CI.
4. From a clean checkout of that release commit, push the matching tag:

   ```sh
   VERSION="v$(sed -n 's/^version = \"\(.*\)\"/\1/p' Cargo.toml | head -n 1)"
   git tag "$VERSION"
   git push origin "$VERSION"
   gh run list --workflow release.yml --limit 5
   gh run watch RUN_ID --exit-status
   ```

   Select the Release run whose tag is `$VERSION`.

5. The Release workflow uses cargo-dist to build platform archives, installers,
   and SHA-256 files, then creates the GitHub Release. Confirm the Linux
   x86_64 asset exists:

   ```sh
   gh release view "$VERSION" --json assets -q '.assets[].name'
   ```

6. After a successful stable release, the Homebrew, Scoop, Nix, Docker
   image, APT and RPM workflows run automatically; see below.

## Automated updates

- A successful stable tag release triggers the Homebrew, Scoop, Sync Action, Nix
  and Linux package repository update workflows. Pull request runs, failed
  releases, prerelease tags, and releases from other repositories are ignored.
- Each updater runs the helper script from the workflow revision, then resolves
  the stable tag and downloads that release's artifacts. A manual run accepts a
  stable tag and uses the same artifact checks.
- Before publishing, each updater checks the downloaded archive against the
  release's cargo-dist `.sha256` file. A missing or invalid checksum stops the
  update without changing the package repository.
- Scoop installs the desktop app from `LibrePaper_<version>_x64-portable.zip`,
  which holds the signed app and `librepaper.exe`.
- Homebrew publishes only the cask `Casks/librepaper.rb`. It installs the
  notarized macOS app from `LibrePaper_<version>_universal.dmg` and links both
  commands.
- "Update Sync Action" copies `tools/sync-action/` as of the release tag to
  `LibrePaper/sync-action`, tags the next `v1.<minor>.0` and moves `v1` to it.
  It stops when the tag's `action.yml` does not pin the tag. A breaking change
  to the Action's inputs needs a person to cut `v2`.
- "Update Nix package" commits `nix/source.json` to main.
- "Update Linux package repositories" asks `vincentarelbundock/apt` and
  `vincentarelbundock/rpm` to rebuild. They serve the release's own `.deb` and
  `.rpm` unchanged, skip prereleases, and rebuild nightly anyway, so a missing
  token or a failed nudge only delays the update by up to a day. The run first
  checks that both repositories' `projects.json` list librepaper and fails when
  either does not, so a release that apt or dnf users cannot install shows up red.
- User install commands live on the [desktop app page](desktop-app.md). Update it when
  a distribution channel changes.

## Desktop app signing

The desktop app is signed on Windows and signed and notarized on macOS. Settings, credentials, test releases and troubleshooting are in [Release binaries](dev/release-binaries.md).

## VS Code extension

The extension is a separate VSIX artifact. The `Release VS Code Extension`
workflow checks out the stable tag, runs `npm ci` in `editors/vscode`, packages
platform VSIX files with `npm run package`, and uploads them to the same GitHub
Release. It uses Node 24.

The extension prefers a bundled platform binary and then `librepaper` on
`PATH`. If a release cannot provide a matching binary for a platform, document
that users must install the desktop/CLI package separately or set the
machine-scoped `librepaper.binaryPath` setting. A VSIX without a usable CLI is
not a complete installation.

Marketplace publishing is optional. Store the publisher tokens as Actions
secrets (`VSCE_PAT` for Visual Studio Marketplace and `OVSX_PAT` for Open VSX),
grant them only to the publishing job, and never include them in logs or package
contents. GitHub's normal
`GITHUB_TOKEN` is sufficient for attaching a VSIX to the repository Release.

## Repository secrets

Configure these Actions secrets in `LibrePaper/librepaper`:

| Secret | Use | Required access |
| --- | --- | --- |
| `HOMEBREW_TAP_GITHUB_TOKEN` | Push `Casks/librepaper.rb` to `vincentarelbundock/homebrew-tap` | Contents write |
| `SCOOP_BUCKET_GITHUB_TOKEN` | Push `bucket/librepaper.json` to `vincentarelbundock/scoop-bucket` | Contents write |
| `SYNC_ACTION_GITHUB_TOKEN` | Push to `LibrePaper/sync-action` and move its `v1` tag | Contents write |
| `APT_REPO_TOKEN` | Send `repository_dispatch` to `vincentarelbundock/apt` | Contents write (optional) |
| `RPM_REPO_TOKEN` | Send `repository_dispatch` to `vincentarelbundock/rpm` | Contents write (optional) |

Each token is used only by its matching update workflow. Keep the Release
workflow's `GITHUB_TOKEN` permissions limited to release tasks. Update scripts
send channel tokens to Git through an HTTP authorization header; they do not
place credentials in clone URLs or output.

LibrePaper is distributed under the MIT License. Package definitions declare
`MIT`; the license text is in the repository root `LICENSE` file.
