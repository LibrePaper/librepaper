# Stage 9 test results

Measurements were taken on Linux 6.18 x86-64 on an AMD Ryzen AI 7 PRO 450 with 16 logical CPUs and 54.6 GiB RAM, using Node 24.22.3 and Rust 1.100.1. Other jobs were active during measurement. See the [suite inventory](test-inventory.md), [behavior matrix](test-matrix.md), and [test tiers](test-tiers.md) for coverage, prerequisites, and commands.

## Browser suite timing

The original Stage 8 runner (`6e62d570d`) returned success after 14m34s. It hid per-file skips. Its maximum child RSS from GNU time was 1.84 GiB. The following [calibration data](test-calibration.json) use the new scheduler at `414623647`. All eight runs used the same prerequisites. Each included the pin check and 86 unique files, scheduled once each. The first series used 4, 2, 6 and 1 workers. The second used 6, 4, 2 and 1.

| Workers | First run | Repeat | Sampled peak RSS, GiB |
|---:|---:|---:|---:|
| 1 | 842.7 s | 826.8 s | 5.45 / 5.37 |
| 2 | 475.6 s | 441.7 s | 6.24 / 6.19 |
| 4 | 257.7 s | 249.1 s | 10.04 / 9.97 |
| 6 | 196.7 s | 192.8 s | 14.06 / 13.77 |

The four-worker default reduced mean wall time by 70% relative to the same runner in single-worker mode. Six workers saved another 59 seconds at a cost of roughly 4 GiB more sampled RSS. The sampler sums Linux process-tree RSS and counts shared pages more than once. Avoid comparing it directly with GNU time. The first series overlapped some smaller checks. The second ran without other test jobs.

Every run had 79 passes, seven skips and zero failures. The seven skips were agent compilation, live preview, transport, three LaTeXML fixtures and the PDF viewer corpus. Paper overlay and typing checks omitted the LaTeX column. The first run also logged an unchanged translation build as a skip. The final runner ignores that build message. Calibration used only `LIBREPAPER_TEST_BINARY`, so the result measures scheduling, with less coverage than the final database-backed gate.

With existing dependencies and pins, `cd web && bun run build` took 23.05 s with an empty output directory and 22.73 s with existing output (1.19 and 1.20 GiB sampled RSS). This excludes initial dependency downloads and a cold Rust toolchain build.

## Shared Chromium fixture pilot

Three theme cases ran with a fresh Chromium context per case, first in dark, light, system order and then in reverse. The pilot timings exclude fixture source generation and HTTP server startup. Phase timings are sums across the three cases.

| Fixture bundle | Chromium process | Wall time, forward / reverse | Vite builds, forward / reverse | Chromium launches, forward / reverse |
|---|---|---:|---:|---:|
| Per case | Per case | 2,201 / 998 ms | 194 / 183 ms | 254 / 235 ms |
| Shared | Per case | 2,114 / 1,838 ms | 56 / 54 ms | 228 / 205 ms |
| Per case | Shared | 774 / 832 ms | 161 / 176 ms | 78 / 74 ms |
| Shared | Shared | 704 / 651 ms | 52 / 55 ms | 75 / 70 ms |

Case execution and reload together took 160–189 ms per run. Chromium shutdown accounted for 1.36 s in the first per-case baseline run and varied across runs. All 24 cases passed. The pilot isolates fixture state with fresh contexts. The real suites retain separate browser processes because they exercise profiles, restart and native input.

## Executed scenarios and reliability

- Focused editing passed 30 tests in 0.38 s. The fast tier passed 46 in 12.29 s and later passed 47 in 10.14 s with the quota scenario. Both met the warm targets. The CI workspace subset passed in 103 s with the previous version and Visual review explicitly omitted.
- A stricter read-only check initially timed out looking for text in the parent page. Waiting for the rendered iframe fixed the selector. Source and Visual both recovered the exact edit after the simulated downgrade and sent no document updates while restricted. The offline test closed Chromium and reopened the same profile before delivering the edits.
- Enabling transport revealed that the fixture requested a reader link with a revoked cookie. Creating the link before sign-out preserved the fresh reader scenario. The rerun passed in 21.6 s with optional MinIO disabled. Agent compilation and live preview also passed with the binary and local mirror.
- Scheduler fixtures exercised duplicate selection, timeout, missing assets, missing database, nonzero exit, interruption with a child process, retained first failure, malformed timing history, traces and screenshots. Missing required rollback input and zero-second throughput runs failed before starting a deployment.
- Replaying the original transport failure selected just that file and passed against PostgreSQL. An explicit retry without the LaTeX mirror returned status 1 when the file skipped. Both original reports remained byte-for-byte unchanged, including when the output was a symlink to the input.
- Eighty additional seeds (2 through 81) passed with generated editor, reader and returning-editor sessions. This exercises the client role contract with separate persistence for editors. Server-side enforcement requires the separate deployment tests.
- The mutation runner reproduced a generated seed 42 failure twice and minimized it to renaming `offline-role.md` followed by reconnect. The failing assertion distinguishes transport acknowledgment from durable coverage. Replay the mutation pilot with `node tools/test/mutations.mjs`.
- Real server revocation passed three consecutive runs in both Source and Visual. The Visual case checks the local edit and Ctrl-S status through Source, then returns to Visual before revocation. Both require the denied Reader heading, no editable surface, zero outgoing document updates and an unchanged owner snapshot. An earlier page close stalled during reload. The final test waits for the heading and closes both pages together at context teardown.
- A simulated IndexedDB quota abort reached a real project session. An explicit retry stored exactly one update. A reopened session recovered the exact text and vector and stayed pending until the durable vector arrived.
- A concurrent move and edit converged on a whole placement. Seed 3247 still exposes a separate failure to follow the surviving text. Two concurrent operations reproduce the index disagreement from seed 3437. Delete the first character of “two” in “one two three” and insert “X” there on another peer. The cursors cover “wo” while the loaded index includes “Xwo”. The focused run passed 34 tests with three expected failures across these two known defects. Only the reduced index comparison is marked TODO in the new fixture.

## Combined checks

The PR tier at `0a7a9850a` passed in 12m25s, exceeding the provisional five-minute target. All six component cases, 11 integrations and eight workspace entries ran. Cross-version rollback was outside this PR run.

A timing pilot at `8d3b7b724` ran just the six component cases and 11 integrations against one built binary. They passed in 284 s sequentially and 158 s concurrently. Clearing completed deadlines at `041f35b1d` then cut the export fixture from 125 s to 6 s. The six-case browser runner went from 149 s to 34.3 and 34.4 s, with optional MinIO still skipped. After the timer fix the same selections passed in 138 s concurrently and 165 s sequentially. These gains overlap. Keep scheduling unchanged pending more repeats. The serial run overlapped focused revocation checks. Next, try sharing a Vite build between the menubar and shortcuts fixtures with separate browser profiles and both run orders.

The full tier at `0f9ef23d8` passed in 20m07s with rollback and Quarto required. This exceeded the provisional 15-minute target. A later tier change reuses the binary already built by the standard checks. The timed run included a redundant build before workspace tests.

| Suite | Result |
|---|---|
| Rust | 1,724 passed, 449 skipped by the standard selection |
| Web | 1,480 passed, two TODOs, no type errors or warnings |
| Tools | 3,068 passed |
| Browser | 83 passed, three skipped. Separate runs below exercised all three |
| Deployment | All six browser scenarios and 11 integration files passed |
| Workspace | All ten entries passed, including Source, Visual, Neovim and rollback against a compatible pre-Stage-8 build |

Supplying the pinned LaTeX mirror over loopback exercised the two missing paper tests and the omitted overlay and typing cases. Generating the PDFs exposed five stale assertions in the viewer. The revised test exercises lazy page mounting, all seven pages across two short PDFs and viewport-limited painting on a 150-page document. It passed five consecutive reruns and a separate local run of the CI command with a positive second-document text assertion. The workflow now installs CM Super fonts and requires a passing report. GitHub-hosted execution remains unverified.

The separate PostgreSQL run initially exposed a race. A socket’s two-second authorization timer could flush the update before the test installed its failure trigger. The revised gate arms the trigger first and verifies that no write was attempted before revocation. All 432 cases in that run then passed. A further regression leaves the editor idle so the timer must handle revocation. The idle and ping variants each passed three consecutive runs, including rollback of the failed write and successful retry.

The optional MinIO scenario could not start. Both Quay and Docker Hub denied image pulls. This leaves the S3 path unverified here. The aggregate nightly and release tiers were not run. Platform VMs, fuzzing, Compose installation and a complete backup drill remain outside the full tier. The combined timings above refer to the listed revisions. Later changes received focused checks.

## Coverage and performance

| Instrumented scope | Tests passed | Lines | Branches | Functions |
|---|---:|---:|---:|---:|
| JavaScript session, edit transactions, edit history, and offline persistence modules | 33 | 82.88% | 78.58% | 83.00% |
| Rust `librepaper-document` unit harness, including inline tests | 181 | 92.84% | — | 92.84% |

The Rust harness also reported 94.04% region coverage. The mutation pilot caught all four changes under test. They accepted stale revisions, permitted read-only rename, treated transport acknowledgment as durable, or dropped the boundary after an isolated edit. Two suites detected the last mutation.

These are targeted measurements. There is no comparable pre-change coverage baseline. No thresholds were inferred.

### Typing and sustained load

With the browser pool idle and the LaTeX mirror provisioned, the unchanged 25 ms median and 40 ms p95 limits passed in all five formats.

| Main-thread ms per keystroke | Median | p95 |
|---|---:|---:|
| Markdown | 16.4 | 18.1 |
| Quarto | 18.2 | 19.2 |
| Org | 11.6 | 15.1 |
| Typst | 13.2 | 14.5 |
| LaTeX | 11.2 | 13.8 |

**Release qualification failed twice.** Reproduce with `LIBREPAPER_REQUIRE_THROUGHPUT=1 tools/test/suite throughput` using Docker and the release toolchain. Three concurrent editors append to a 1 MiB document for ten minutes. The first projection after typing took about 25 seconds in both runs. The sequencer rejected it under its existing 10-second build deadline. This is the uncompacted benchmark workload. No production storage or timeout code changed.

The [repeat report](test-throughput.json) from `b95588862` records 14,820 accepted edits, zero retries, 21 rows written and 135 µs p99 relay latency. The cold projection failed after 25.44 s. Warm projection, eviction and expansion sampling were never reached in either ten-minute run. Keep this gate red until the projection meets the limit. Investigate replay of the 3,345,032-byte log separately from network and relay latency.

A separate 30-second diagnostic reached the remaining phases. It accepted 744 edits, projected the document in 111 ms and rebuilt it after eviction in 106 ms. The expansion cohorts (20 uploaded and 20 typed documents) grew process RSS by 108,462,080 bytes for 47,610,440 log bytes, a factor of 2.28. The longer log remains the release criterion.
