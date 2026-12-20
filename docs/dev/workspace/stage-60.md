# Stages 50–60 workspace qualification

[Stages 41–46](stage-46.md) recorded historical checkout failures despite readable saved frontiers and active document heads. Some older full Loro snapshots omit the materialized state of deleted text containers while retaining their operations. Reverse checkout can then fail on a text retain or deletion. A checkout just before the deletion can even succeed with an empty file. A synthetic legacy snapshot reproduces that failure and exercises the production recovery path.

On a full document, the sequencer retries a failed reverse checkout only for the two Loro text validation errors and with the source at its original frontier. The length in that error can include earlier insertions in the same diff. A successful checkout that revives a missing or replaced file text container also needs replay. A failed checkout must leave the source attached at the head or the sequencer discards the cache.

Forward replay imports the operation prefix into a fresh document in the blocking pool, with the same transient allowance as a cold build. Both the operation vector and the state frontier must match. The [synthetic Loro 1.16 fixture](../../../crates/librepaper-engine/src/log/fixtures/README.md) checks both frontiers, file identities and the ability to edit the source afterward. Shallow history retains its existing checkout path.

The separate backup verifier checks recovered content against saved tree digests where available and compares projected history across engines. Its compatibility rules account for the old main-file fallback and former script extensions. Records without saved digests have cross-engine comparison only. The verifier works on an isolated restore and never writes a repair. See [historical backup qualification](../../../tools/test/backup/historical.md).

## Evidence by failure boundary

| Boundary | What the exercise observes |
| --- | --- |
| Transport acknowledgement and durability | The workspace trace leaves edits pending after receipt and after a stale durable vector. A covering durable vector clears them. A lost acknowledgement and duplicate delivery exercise replay without duplicate text. |
| Browser persistence | The offline deployment reloads, crashes the renderer, then relaunches with the same profile. The server snapshot still has the original source before reconnect. Journal fixtures check concurrent edits and retained historical cuts across compaction and reload. |
| Concurrent restore | A coauthor adds a duplicate of an annotated passage. Later the coauthor edits while the room socket is disconnected and the owner restores a version. The test checks the merged text on the server and in a fresh profile, the discussion and the highlighted occurrence in Source and Visual. HTTP remains available. |
| Server restart | Two browser editors make overlapping and separate offline edits, reconnect and agree with the server on exact source. They close before restart. A fresh Reader checks the recovered source. |
| Shutdown and abrupt exit | The sequencer shutdown test waits for buffered work and drains it. The offline deployment kills the application after the draft syncs and all clients close, then checks exact source after restart with PostgreSQL still running. |
| Offline permissions | Downgrade during reconnect keeps the draft pending locally, sends neither a vector nor an update, and recovers the draft from local persistence. |
| Partial multi-file edit | A stale second plan or duplicate file rejects the batch before opening an undo group. The Insert browser fixture checks committed failure, retry and undo. The seeded collaboration campaign checks a successful multi-file edit and undo against concurrent remote work and a fresh replica from the persisted snapshot. |

## Test tiers and effectiveness

Use the [test tiers](test-tiers.md) to select the run. Fast and focused tests exercise explicit state and content assertions. The shared projection trace compares file identity, paths, text, diagnostics and digests in Rust and JavaScript. The workspace deployment suite exercises real browser and application restart boundaries. Nightly and release tiers add their documented infrastructure and compatibility cases.

The workspace qualification workflow enforces focused line and branch floors for six editing and persistence modules. The extended mutation campaign challenges stale Visual selection handling, Cut capability and edits made during the first offline disk read. Node reported the same 158 covered branches out of either 167 or 169 for edit transactions across repeated runs. The fixed floor uses the lower measured percentage. The mutations check whether selected assertions catch deliberate behavior changes.

Run these optional diagnostics from `web/` after preparing browser dependencies and generated messages.

```sh
WORKSPACE_LONG_TRACE=1 node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs --test tests/unit/workspace-trace.mjs
LIBREPAPER_MOUNTED_COVERAGE=1 BROWSER=chromium node tests/browser/run-code-browser.mjs
```

The long trace performs 6,144 edits across 24 reloads. Its memory and timing figures describe one process and have no pass threshold. The Chromium report counts a Svelte line if any generated position mapped to it executed. Its denominator includes only mapped lines in observed page chunks. It excludes workers, unloaded chunks and branch coverage. Keep this report separate from the Node module floors.

## Qualification evidence and limits

The isolated rehearsal used the same pinned backup as the failure investigation. The candidate reconstructed every expected head and historical label through the normal sequencer path. The previous release still needed verifier recovery for some labels. The migration fingerprints matched and the independent replay reported no errors. The restore was removed. No stored history was rewritten.

Both the collaboration schedule and project intent campaigns passed 1,000 seeds with `CAMPAIGN_SEED=60 CAMPAIGN_COUNT=1000`. The long trace passed all 24 reloads. The projection trace replays one shared sequence in JavaScript and Rust. The two randomized campaigns use JavaScript replicas.

The central run passed 1,623 web unit tests, five focused integration files and 1,794 Rust tests. The Rust runner skipped 455 cases. Rust formatting and workspace Clippy completed. The extended mutation campaign detected all 120 changes. The mounted Run fixture exercised 1,954 of 3,908 mapped Reader lines in one run. That result describes this fixture only.

The browser cases check image sizing, frame origin isolation, Markdown and Quarto PDF eligibility, partial Insert outcomes, concurrent edits, crash recovery and permission changes. Retain the static checks for stale annotation UI and LaTeX owner wiring until a mounted fixture can observe the same transitions.

These checks do not establish universal downgrade compatibility. In particular, older software cannot discover suggestions held exclusively in the newer scoped cache. Preserve that cache for recovery by a compatible client. See [Stage 23](stage-23.md). The remaining [release requirements](compatibility.md) still apply.
