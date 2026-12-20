# Stage 24 qualification and follow-up

Stage 24 extends the [Stage 23 recovery qualification](stage-23.md) with real deployment scenarios for discussion, history, access changes, and cross-client editing. It adds broader coverage reporting and mutation cases, reproducible Reader parity artifacts, and a focused fix for anchors detached by undoing a whitespace-padded paste after a cut.

The history scenario checks two-author discussion and replies through restore and trim, an HTTP outage and outbox retry, live presence, stable anchor identity, and rendered history checkpoints. The access scenarios check that downgrades with pending work respect the current role, that the two caches recover independently after promotion, and that recovery survives a rollback round trip through the published previous build. The packaged bridge scenario checks exact shared text and peer undo on a deployed room. Parity records binary and source digests, exact source, and five Reader frames for a fixed Markdown fixture.

## Reproduction

Use built candidate and published v0.0.105 executables, Chromium, the packaged bridge and Neovim where required, and disposable PostgreSQL. Set `LIBREPAPER_TEST_BINARY`, `LIBREPAPER_PREVIOUS_BINARY`, and `LIBREPAPER_TEST_POSTGRES_URL` for the deployment cases. Pass absolute paths for the binaries.

```sh
node web/tests/e2e/history-browser.mjs
node web/tests/e2e/workspace-offline-role.mjs
LIBREPAPER_PREVIOUS_BINARY=/absolute/path/to/stage-zero node web/tests/helpers/stage24-parity.mjs /tmp/librepaper-stage24-parity --source-edit-only
tools/test/suite throughput
tools/test/coverage-wide.sh /tmp/librepaper-stage24-coverage
node tools/test/mutations.mjs --extended --report /tmp/librepaper-stage24-mutations.json
```

For rollback use the published v0.0.105 binary. For the separate parity trace build the reference at `8b6897832975b003ad35dd8216785f472f6e0b7f` with the same assets as the candidate. The SHA-256 of `assets.lock` was `2ddabee5185c5755fbc6be49a9485d425d03e97dd35effae6c2de84e415312df`. Run `tools/test/suite workspace` for the packaged bridge and rollback scenarios.

The throughput suite starts its own disposable PostgreSQL instance. The coverage wrapper accepts a baseline coverage JSON path as an optional second argument and requires the active Rust toolchain's LLVM tools.

## Recorded results

The [local 600-second](test-throughput-stage24.json) release-profile run on PostgreSQL 17.12 accepted 14,838 edits from three editors with zero retries. The 95th percentile relay latency was 79 µs. First projection took 63.540 ms and the rebuild after eviction took 65.488 ms. The run collected 50 warm samples and measured 2.248× memory expansion against a configured limit of 6×. The Rust code was unchanged throughout this stage.

The browser regression initially reproduced a detached comment after undo restored the exact text of a cut. A padded paste now records its original cut site. Undoing that paste gives the same deletion a second, history-only match at the original site. Consuming either match removes both. Tests cover repeated words, redo, intervening deletion, unrelated reinsertion and two threads sharing one passage.

Repeated trims exposed a second correctness issue. After the first restore and trim, the owner could see a cached source and type, but the session failed to join. Replaying the captured shallow snapshots in order left missing operations. The newer snapshot alone loaded correctly. [Session recovery](session.md) describes the guarded retry. The deployed test checks that a second edit reaches the server, that the pending reply appears once, and that both restore and trim cycles preserve the discussion.

## Selected module baselines

The Rust figures use LLVM line records for each crate’s own instrumented library test binary. They exclude inline test modules and test-only helpers. Other binaries and deployed tests contribute no counts. The four runs passed 226 document, 304 engine, 203 room and 499 server cases. Two separate engine performance probes were filtered. For reproduction, compile each crate with `cargo rustc --profile test --lib -p librepaper-<crate> -- -C instrument-coverage`, run its test binary with `--include-ignored --test-threads=1 --skip typing_history_reconstruction_probe --skip benchmark_shared_fanout`, merge profiles with llvm-profdata and export LCOV with llvm-cov.

The web figures use the Node unit reporter on production sources under `web/src`, excluding generated messages. V8 counts source lines including some non-executable lines. Its percentages are not directly comparable to LLVM. Browser test execution is separate. [Files outside the Node sample](stage-24-uninstrumented.txt) lists tracked JS, TS and Svelte sources absent from the run, excluding declarations and generated messages.

| Module | Lines hit | Line coverage | Branch coverage |
|---|---:|---:|---:|
| document / `anchors.rs` | 868/931 | 93.2% | — |
| engine / `sequencer.rs` | 1276/1564 | 81.6% | — |
| server / `history.rs` | 673/919 | 73.2% | — |
| room / `command.rs` | 54/109 | 49.5% | — |
| `anchors.js` | 1629/1644 | 99.1% | 92.1% |
| `document-session.js` | 216/216 | 100.0% | 92.9% |
| `edit-history.js` | 73/73 | 100.0% | 100.0% |
| `edit-transactions.js` | 357/358 | 99.7% | 93.8% |
| `editor-controller.js` | 93/93 | 100.0% | 95.1% |
| `offline-persistence.js` | 525/548 | 95.8% | 85.4% |
| `offline-projects.js` | 206/206 | 100.0% | 74.6% |
| `project-identity.js` | 38/38 | 100.0% | 94.1% |
| `project-session.js` | 1716/1725 | 99.5% | 92.2% |
| `reader/collaboration.js` | 335/338 | 99.1% | 75.5% |
| `reader/offline-recovery.js` | 33/33 | 100.0% | 86.7% |

Room command parsing, history and sequencing need more evidence before setting a 90–95% gate. Report module results independently so high coverage in the editor cannot hide a gap in recovery.

## Verification

- The extended campaign killed 114 distinct mutations. All 20 controls passed. Several suites detected the same mutation.
- The unit run passed 1,603 cases without skips. Node reported 87.07% lines and 84.25% branches across instrumented sources. The inventory lists 235 absent files, including 127 Svelte components.
- Separate cases passed for an aborted compaction commit across an engine restart and a seeded Rust and JavaScript history round trip.
- The mounted anchor test and Svelte type check passed. The latter reported zero warnings.
- With jscpd 5.4.3 on `web/tests/e2e` at five lines and 35 tokens, moving authenticated snapshot reads into the deployment fixture reduced duplicate blocks from 25 to 18 (4.6% to 3.3%).
- Chromium 157.0.8103.78 matched 25 pixel comparisons with exact geometry on the cross-run pairs in the Source-edit trace. It ran the reference twice, opened Visual after editing Source, and checked the server text and stable file identity after restart on every run.
- Omitting `--source-edit-only` adds an edit in Visual. The candidate completed that trace. Stage 0 reported Svelte `effect_update_depth_exceeded` during Visual editing, including on a fresh Visual open after the server accepted the edit. Full two-mode parity remains unverified.
- All ten cases in `tools/test/suite workspace` passed on the build at `ef2510895`, including rollback and the Visual review. The history deployment separately passed both restore and trim cycles on that build. Later changes journal edits made before hydration, keep legacy migration in the original startup path and retain the retry marker on cached metadata boot.
- The final rerun of all 114 mutations, 42 focused tests, mounted editor, type check, builds, trim deployment and web unit measurements used `1d75b3488`.

## Scope and remaining evidence

Repeated captures also exposed a 15-pixel variation on a rounded narrow toolbar border, including between two runs of the original build. On the final normal Chromium run the reference and candidate matched, but the second reference differed. Exact screenshot stability remains open. The focused parity fixture covers Markdown Source and Visual, the File menu, named-history empty state, and a narrow viewport. It samples rendered and interactive state on one browser configuration. The wider reader matrix, restored-document qualification, and compatibility requirements remain in force. A pre-scoping build does not discover pending work held only in the suggestion-scoped cache. Reopen with a compatible client to replay that work, and preserve the original profile throughout the round trip. [Release requirements](compatibility.md) · [Role-scoped recovery](session.md)

The cut recovery applies to a whole anchored selection padded with whitespace. A concurrent edit before either site can shift its offset and leave the comment detached. Support for shifting sites across remote edits, passages with internal subranges, and additional comments created during a move needs separate tests. The reply outage rejects the first request before acceptance. It does not simulate a lost response after acceptance. Distinguish this from the separate two-author order checks. Identical passages with file rename and stale-frontier refusal remain separate deployment cases to add.

Further duplication candidates are the join paths in `project-session.js`, the Source rename preflight in `Editor.svelte`, write and result handling around Insert, and scratch decoding in `offline-persistence.js`. Consolidation should preserve join ordering and cancellation, the preflight before the first write, Source and Visual acknowledgment and focus behavior, and separate quarantine and replay of each cache scope.
