# Workspace test tiers

Run these commands from the repository root. See the [test matrix](test-matrix.md) for scenario coverage, the [inventory](test-inventory.md) for CI jobs, and [test results](test-results.md) for measured runs.

```sh
make pins
(cd web && bun install --frozen-lockfile && bun run i18n)
node tools/test/tier.mjs fast
node tools/test/tier.mjs focused editing session
node tools/test/tier.mjs focused web/tests/unit/workspace-trace.mjs
node tools/test/tier.mjs --list affected web/tests/browser/editor-browser.mjs
```

| Tier | Runs | Preparation |
|---|---|---|
| `fast` | Node unit tests for editing, selection, history, session, collaboration and render, plus tracked changes, offline persistence and workspace traces. | Node with TypeScript transformation, Bun dependencies and generated messages. |
| `pr` | `make test`, checkout binary, deployment integrations, six Chromium cases (editor, offline reload, transport, tracked changes, frame isolation and export), and the workspace suite. | Normal build tools and pins, Chromium, Docker for disposable PostgreSQL, Neovim, Bun and a LaTeX mirror for Visual review. |
| `full` | `make check` (including all browser components, deployment browser cases and integration), then workspace. | Same as PR. Quarto and R enable Quarto publishing and its R workload. |
| `nightly` | Full, plus PostgreSQL-gated Rust, fuzzing, ignored companion render integrations and Windows VM wrapper tests. | Quarto and R required for deployment publishing. Install the external render toolchains, nightly Rust and cargo-fuzz for the additional suites. |
| `release` | Nightly, plus packaged Compose installation, encrypted backup and restore with replay verification, and typing throughput on fresh PostgreSQL. | Docker Compose, age and age-keygen, a LaTeX mirror and absolute executable `LIBREPAPER_PREVIOUS_BINARY`. The workspace suite requires cross-version and rollback cases. |

Use `--list` to print a plan. `focused` accepts `editing`, `session`, `render` and repository-relative unit test paths. `affected` runs individual tests only when every supplied path is an existing top-level unit or browser test. A production source path, deleted test, shared helper, or any other path selects `full` for the entire invocation. It has no source-to-test mapping. Pass the complete changed-path list. The tier runner clears inherited database URLs and the test binary override. For a direct suite invocation, use a dedicated disposable database if supplying credentials.

The workspace suite runs the editor bridge tests and the workspace deployment cases. Set `LIBREPAPER_PREVIOUS_BINARY` to exercise the previous release and optionally `LIBREPAPER_PREVIOUS_BRIDGE_CLI` for the Neovim rollback. That override must support both the server and the embedded bridge. Outside release, omitting the previous binary skips those two cases. `LIBREPAPER_WORKSPACE_CORE_ONLY=1` skips Visual review. The Visual trial and LaTeX deployment scenarios have individual entry points in the [reader baseline](reader-baseline.md). SQLx cache checks still use `tools/dev/db sqlx-check`.

## Browser reports and retries

```sh
LIBREPAPER_BROWSER_REPORT=/tmp/librepaper-browser.json \
  node tools/test/tier.mjs pr
node tools/test/tier.mjs failed /tmp/librepaper-browser.json
```

The browser report includes per-file status, elapsed time, log paths, skip messages and replay commands. Logs and diagnostic artifacts stay in the run directory. Check skip messages for omitted paths within a passing file. The retry selector reruns unsuccessful or incomplete browser files from the report. A skipped or missing replay result fails the retry. Set a different output path to collect the retry alongside the initial failure. Paths that refer to the original report preserve that file. Use `tools/test/suite browser editor-browser.mjs` for a direct case selection and `LIBREPAPER_BROWSER_REQUIRE_DB=1` when the case needs the app binary and PostgreSQL. Set `LIBREPAPER_CHROMIUM` if the browser is outside PATH. The runner defaults to four workers. `LIBREPAPER_BROWSER_WORKERS` accepts 1 through 6 and cases with fixed-range ports or latency measurements can run exclusively.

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

For a short harness check, run `LIBREPAPER_BENCHMARK_SECONDS=30 tools/test/suite throughput`. This starts a fresh PostgreSQL container, retains its measurement report and removes the container. The release tier always uses the full ten minutes and requires a usable memory expansion measurement.
