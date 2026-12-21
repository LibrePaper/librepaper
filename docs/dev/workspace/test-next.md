# Workspace testing after Stage 10

## What changed

Both [Stage 10](test-stage-10.md) anchor failures are required assertions in the [Loro tests](../../../web/tests/unit/anchors-loro.mjs). A trim keeps a stored placement when its cursors still agree with the planned range. That avoids overwriting a concurrent move in seed 3247. On import, the index resolves affected endpoints against the document, including collapsed ranges. Seed 3437 and reduced fixtures exercise this with combined and separate deliveries.

The engine now imports the base or opening separately, then batches a tail of 32 or more updates. Shorter tails use individual imports. The [previous ten-minute runs](test-results.md) missed the ten-second reconstruction deadline. The repeat used the same deadline and release checks.

The [reviewed replay build](test-throughput-replay.json) accepted 14,838 edits from three editors in 600 seconds with zero retries. First projection took 66.004 ms, compared with the previous 25.44 s failure. Rebuilding after eviction took 59.858 ms. The run completed 50 warm samples and measured 2.25× memory expansion against a configured factor of 6. The report rounds warm timings down to whole microseconds.

These are local results using the release benchmark binary and throughput checks with disposable PostgreSQL 17.12 on tmpfs. The run overlapped an earlier candidate on a separate cluster and some other checks. Repeat on an isolated release runner before treating timings as a performance baseline.

`make test` passed 1,781 Rust tests (453 skipped), 1,574 web tests and 3,081 tooling tests before the last grouped-undo changes. After those changes, 145 focused web tests, the Chromium anchor fixture and type checks passed. The seeded Rust–JavaScript history test also passed.

## Stage 16 progress

Local qualification passed all ten workspace cases and six standard deployment cases. Cross-version and rollback used an earlier development binary, not a released build. The separate Markdown and Typst trial build and the standalone LaTeX deployment also passed. An intermittent Neovim caret failure prompted sending the departure before flushing the local snapshot. Both subsequent packaged bridge runs passed with the original deadline.

With `CAMPAIGN_SEED=4147483647 CAMPAIGN_COUNT=1000`, the collaboration campaign completed in 185 seconds with peak resident memory of 1,176,112 KiB after yielding between batches. The earlier run was stopped after nearly eight minutes at 2,424,644 KiB. The extended mutation run detected all 106 curated changes. The web portion of the [coverage pilot](../../../tools/test/coverage.sh) measured 97.72% line and 89.36% branch coverage across its six selected modules. These measurements exclude mounted Svelte components and do not establish repository-wide coverage.

The [live history scenario](../../../web/tests/e2e/history-browser.mjs) mounts the owner's Source editor and history comparison, restores through the UI, and checks the exact restored source in fresh server reads. Two authenticated authors create and edit discussion through the server API. Reads as each author compare thread and reply IDs, order, attribution, bodies, and resolution across restore, including discussion added after the checkpoint. A thread anchored after an emoji checks immutable original identity, exact UTF-16 endpoints, file identity, and the attachment's tree digest across source edits and restore. The scenario covers mounted Source and history UI and two-author discussion durability. The [Stage 24 record](stage-24.md) updates this baseline with Visual attachment display, two-author presence, both reply acceptance orders around restore and the refusal of a trim with two editors connected.

The [seeded collaboration campaign](../../../web/tests/unit/collaboration-campaign.mjs) now checks cached anchor results against fresh resolution on each replica, including inactive files, local operations, rejoin and reordered delivery. It checks exact source through an offscreen insertion, undo, redo, and a second undo, then checks the original notes passage and converged anchor results. This is replica-level evidence. The separate intent seeds and cross-runtime corpus below remain open.

The [editing mutation catalogue](../../../tools/test/mutations-editing.mjs) adds six cases covering document-session observer and snapshot guards, controller selection and Insert-target invalidation, and the Insert rebase boundary.

Stage 13 retired the old CodeMirror Visual harness and moved typing qualification to a [ProseMirror fixture that has since retired](legacy-visual.md). Source keeps native CodeMirror input and Visual keeps ProseMirror input. Both use the shared editing core.

## 1. Test discussion and history together

Start with two authors on a real deployment. The current restore path replaces source while discussion lives in separate database records. Specify current discussion as the expected result, including threads added after the checkpoint. Submitted comment and reply edits do not enter document undo. Reverse one by editing it back and verify that document undo leaves both bodies alone.

- Anchor the second of two identical passages after an astral character. Save a named version. Edit the thread and replies, resolve and reopen, then move, rename, delete, undo, redo and restore. Compare thread and reply IDs, order, authors, exact bodies, resolution, file identity and selected text or detached status in Source, Visual and a fresh server read.
- Deliver a second author's reply edit on either side of restore. Check both acceptance orders and a stale source frontier separately. Each accepted edit must appear exactly once after reconnect. Record explicit rejections.
- Attempt a trim with two active editors. Require HTTP 409 and intact history. Retry after disconnecting one editor with pending edits and a reply. Drop an acknowledgement, restart and reconnect. Require durable writes exactly once and recoverable unsent work. Repeat with a new checkpoint and verify that trimmed history stays unavailable.

## 2. Separate anchor index parity from anchor intent

In the three-peer campaign, check the incremental index against a fresh resolver for the same replica state after each local operation, sync, undo and redo. Include forward and reverse imports, hidden or inactive files, and file switches. Check the complete anchor result, including status and range. At quiescence also require equal document text, version vectors and anchor results across all three peers. A stale cache should fail the index assertion even when the expected surviving passage is unclear.

Keep a second set of assertions for resolver intent. Promote each failure with a specified outcome to a reduced regression fixture. Check original passage identity and the exact range and status using known edit provenance. A matching word elsewhere in the text is insufficient evidence of survival. When overlaps make the surviving-word heuristic ambiguous, retain the schedule and report the heuristic disagreement separately. Use the product's specified placement behavior to decide whether it should become a hard assertion.

A local diagnostic called `overlappingPeers(seed)` with strict checks for seeds 3001 through 4000, recording the first failure per seed. The intermediate import fix alone produced 11 disagreements. The final run at `e3b851872` recorded four disagreements, all in range or status expectations. No index disagreement was observed. Each history stops at its first error. This diagnostic goes beyond the checked-in default campaign.

- Minimize 3077 and 3888 first. Each final document contains a single intact quote after concurrent edits and undo. The resolved ranges are [4,6) and [12,13), while the quotes occupy [4,8) and [14,18). Trace identity through undo before fixing placement.
- Decide how to represent split survivors in 3085 and a surviving boundary insertion after all original characters were removed in 3689. Neither schedule has an unambiguous expected selection yet.
- Add a trim followed by a new insertion at that edge while a peer moves the passage. This second edit may write a fresh placement even when the trim preserved the old one.

Extend the fixed cross-runtime corpus with duplicate passages, astral characters and anchors at both edit boundaries. Author anchors and edits in both runtimes. Move one of two identical passages, insert at the deleted location concurrently, and exercise undo and redo. Import JS updates and snapshots into Rust, return Rust edits to JS, and replay the history in fresh documents. Assert which occurrence owns the anchor at each meaningful checkpoint, with exact endpoints in each runtime's coordinate convention, and require converged text, versions and anchor results after exchange. This catches shared mistakes that index parity alone can miss and checks compatibility with histories authored by either client.

## 3. Interrupt real UI workflows

Mount Source and Visual and downgrade access before the save debounce, after local persistence and before durable acknowledgement. Reload at each interruption. Verify server rejection, visible recovery options and exact local content. For LaTeX, hold compile A, queue export B, edit to C and release A. Check that the exported bytes belong to B and the preview settles on C.

## 4. Gate cold replay on correctness, latency and memory

Compare 31, 32 and 33 updates after the opening against serial replay. Exercise shallow snapshots, persisted rows and buffered edits together. Compare text, frontier and version after eviction. A missing predecessor must leave dependent updates pending and prevent compaction past the incomplete frontier. Supply it after reopening and verify that the edits appear once. Corrupt input must fail without publishing a partial cache.

Keep the 30-second benchmark as a harness smoke test. Require the ten-minute release workload on fresh PostgreSQL to reach cold projection within the existing 10-second deadline, then finish warm projection, eviction and expansion sampling. Record accepted edits, rows and replay bytes, cold and warm times, peak process RSS and retained RSS, with matched baseline and candidate runs. Include a short history and concurrent cold rebuilds when calibrating memory. Apply the existing expansion gate, and set a peak-RSS budget from repeated runs on a fixed runner before using peak memory as a pass/fail criterion. Synthetic import timings explain the replay cost. The full workload determines release qualification.

## 5. Preserve PostgreSQL evidence and keep CI tiers practical

The Stage 10 instrumented local database run passed 120 engine, 60 room and 244 server cases. Combining those line hits with unit evidence raised measured Rust coverage from 53.11% to 84.71%. Keep database-backed coverage identifiable in reports, with the commit, filters, executed and skipped counts, and unit-only and combined totals. A hosted qualification run should publish that evidence before it is treated as a CI baseline.

Run reduced anchor regressions, fixed-seed index parity, cross-runtime fixtures and focused replay correctness cases in PR CI. Use a disposable database for the focused persisted replay and compaction cases. Keep the larger seed campaign, database suite, coverage, mutation runs and bounded fuzzing in scheduled or manual qualification. Publish replay commands, seeds, artifacts and skips. Reserve the full typing throughput and memory gate for release qualification. Missing prerequisites in required jobs should surface as an incomplete gate so a skipped scenario cannot qualify a release.

Measure production branches separately from inline Rust tests and report mounted Svelte coverage separately from web unit tests. Prioritize surviving mutations in the restore, permission and replay paths. For each survivor, record an equivalent change or a missing assertion and add the corresponding regression before raising aggregate coverage thresholds.
