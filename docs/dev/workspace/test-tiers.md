# Workspace test tiers

Run from the repository root. Follow [AGENTS.md](../../../AGENTS.md#run-only-the-checks-your-change-needs) for file-specific checks. Use the tier runner when you need a named workspace suite or a qualification run. See the [test matrix](test-matrix.md) for scenarios, the [inventory](test-inventory.md) for CI jobs, and [test results](test-results.md) for measured runs.

Prepare dependencies and generated messages for `fast` and `focused`.

```sh
make pins
(cd web && bun install --frozen-lockfile && bun run i18n)
node tools/test/tier.mjs fast
node tools/test/tier.mjs focused editing session
node tools/test/tier.mjs --list affected web/tests/browser/editor-browser.mjs
```

| Tier | Choose it for | Runs |
|---|---|---|
| `fast` | A quick workspace unit pass | Editing, session and render groups plus tracked changes, offline persistence and workspace traces |
| `pr` | Broader qualification before review | `make test`, checkout binary, deployment integration, six Chromium component cases and the workspace suite |
| `full` | All browser and deployment coverage | `make check` and the workspace suite |
| `nightly` | Scheduled qualification | Full, plus PostgreSQL Rust tests, fuzzing, external render and Windows VM wrapper tests |
| `release` | Release qualification | Nightly, plus Rust–JavaScript history and anchor comparisons, Compose install, encrypted backup and restore with replay verification, and ten-minute typing throughput |

Use `--list` to print the plan. `focused` accepts `editing`, `session`, `render` and repository-relative unit test paths. Pass the complete changed-path list to `affected`. It selects individual tests when every path is an existing top-level unit or browser test. A production file, deleted test, shared helper or other path selects `full`.

## Prerequisites and skips

- **PR and full.** Prepare the [build tools](../../architecture/building.md#test-suites), Chromium, Docker for disposable PostgreSQL, Neovim, Bun and a LaTeX mirror for Visual review. The tier runner clears inherited database URLs and binary overrides, then selects the checkout binary for suites that launch it. Use a dedicated disposable database when supplying a URL to a direct suite invocation.
- **Ordinary runs.** Local full runs can skip Quarto publishing when Quarto or R is unavailable. The workspace suite skips cross-version and rollback if `LIBREPAPER_PREVIOUS_BINARY` is unset. Set `LIBREPAPER_WORKSPACE_CORE_ONLY=1` to omit Visual review. Inspect skip messages before interpreting a pass as coverage of a specific scenario.
- **Nightly and release.** Install Quarto and R, the external render toolchains, nightly Rust and cargo-fuzz. Both tiers require Quarto publishing.
- **Release only.** Install Docker Compose, age and age-keygen. Set `LIBREPAPER_PREVIOUS_BINARY` to the absolute path of the executable previous release and set `LIBREPAPER_PREVIOUS_BRIDGE_CLI` if the rollback scenario needs a separate bridge CLI. Release requires cross-version and rollback, except that the release after v0.0.105 skips rollback, because v0.0.105 refuses a database with migration `0025`. It also runs Visual review and ignores shorter throughput overrides. Throughput requires a usable memory expansion measurement. The four LaTeX browser cases must run. For a local mirror, set `MIRROR` to its absolute path and install OpenSSL. For a hosted mirror, set both `MIRROR` and `LATEXML_MIRROR_URL` to its HTTPS URL.

See the [reader baseline](reader-baseline.md) for direct workspace reproductions. SQLx cache checks use `tools/dev/db sqlx-check`.

## Accounting for ignored Rust tests

The Stage 60 workspace run skipped 455 tests by design. The new concurrent history comparison adds one. These are counts for the named revisions, not a permanent count threshold.

| Selection | Stage 60 | Where to run it |
|---|---:|---|
| PostgreSQL | 434 | `tools/dev/db test` starts disposable databases. The four groups contain 120 engine, 60 room, 244 server and 10 deployment and startup cases. |
| Benchmarks and diagnostic probes | 13 | Release selects typing throughput. The other probes and destructive capacity runs need their own isolated environments. |
| External renderers | 4 | `tools/test/suite external` requires both Quarto cases, Typst and LaTeX. |
| Backup and migration | 3 | `tools/test/suite backup` requires encrypted recovery. Run the other two with the [synthetic migration rehearsal](../../../tools/test/backup/historical.md#synthetic-rehearsal) after building both versions. |
| Rust and JavaScript history | 1 | `tools/test/suite loro-differential` now runs two named tests. It requires Node and installed web dependencies. |

The concurrent test applies overlapping peer edits in different delivery orders and compares file contents and anchor state at the merged head and a sampled historical cut. Each file starts with a live anchor. JavaScript also imports each final Rust snapshot and checks the file and anchor state again. To replay a reported seed, run `LIBREPAPER_LORO_SEED=42 tools/test/suite loro-differential` with that decimal seed. Release qualification clears the override and runs all four default seeds.

## Browser reports and retries

```sh
LIBREPAPER_BROWSER_REPORT=/tmp/librepaper-browser.json \
  node tools/test/tier.mjs pr
LIBREPAPER_BROWSER_REPORT=/tmp/librepaper-browser-retry.json \
  node tools/test/tier.mjs failed /tmp/librepaper-browser.json
```

The report records per-file status, elapsed time, logs, skip messages and replay commands. A passing file can still report skipped scenarios. `failed` rebuilds the checkout binary and reruns files with failures, timeouts, missing prerequisites, interruptions, incomplete runs or intermittent results. Every selected file must report a pass during replay. Use a separate report path as above to compare both runs.

For one browser file, run `tools/test/suite browser editor-browser.mjs`. Set `LIBREPAPER_BROWSER_REQUIRE_DB=1` when the case requires the app binary and PostgreSQL, and set `LIBREPAPER_CHROMIUM` if Chromium is outside PATH. `LIBREPAPER_BROWSER_WORKERS` defaults to four and accepts 1 through 6. Cases using fixed port ranges or timing measurements can run exclusively.

## Focused coverage and mutation testing

```sh
tools/test/coverage.sh --web-only /tmp/librepaper-coverage
rustup component add llvm-tools-preview
tools/test/coverage.sh /tmp/librepaper-coverage
node tools/test/mutations.mjs
```

Prepare the web dependencies and generated messages first. The focused suite collects Node coverage for project session, document session, editor controller, edit transactions, edit history and offline persistence. Each module has line and branch floors based on the measured baseline in `tools/test/coverage-ratchet.mjs`. Workspace qualification runs the same web gate in CI. The full coverage command also reports coverage for the `librepaper-document` Rust unit-test harness, including its inline test modules.

The mutation harness uses a temporary copy of the web tree to check whether selected assertions catch deliberate regressions. Pass `--extended` to run the campaign used by the scheduled workspace qualification job.

## Comparing runs

`node tools/test/measure.mjs --out /tmp/lp-runs --label fast -- node tools/test/tier.mjs fast` writes numbered logs and JSON summaries without replacing the first failure. Use different `LIBREPAPER_BROWSER_REPORT` filenames for successive runs. The configured file is replaced on each run, while the original report and logs remain in the private temporary directory. Keep those files local because deployment traces can include session information.

Pass browser reports oldest first to `node tools/test/history.mjs run1.json run2.json`. Add `--json` for per-file observations. Timing deltas compare the same worker count and skip messages. An intermittent result requires a pass and a failure or timeout on the same known revision. Check local edits and machine load before attributing a difference to the code.

For a short harness check, run `LIBREPAPER_BENCHMARK_SECONDS=30 tools/test/suite throughput`. This starts a fresh PostgreSQL container, retains its measurement report and removes the container.
