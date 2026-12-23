# Workspace architecture work order

Each stage can span multiple small pull requests. This is the authoritative sequence for changing project lifecycle, rendering, and editing ownership. It incorporates the contracts in [the overview](README.md), [sessions](session.md), [editing](editing.md), [rendering](rendering.md), and [compatibility](compatibility.md). Git and language work are independent proposals. Each implementation pull request should state the user-visible behavior it changes, the owner that moved, the old path removed, the evidence collected, and the recovery path.

Source and Visual are permanent first-class editors. CodeMirror remains the Source editor. ProseMirror remains the Visual editor. Neovim is the third client of the shared editing core through the shipped plugin and `librepaper bridge`. VS Code remains future work. LibrePaper owns shared document behavior over Loro, including transactions, tracked changes, comment anchors, undo and redo, presence, and commands. Loro's existing `UndoManager` remains the history engine. The work order extracts its coordination from CodeMirror in stages. Removing the hidden CodeMirror view is a destination gated by demonstrated equivalence. Lifecycle work can proceed independently.

## Stage 0. Probe current document safety

The recorded Stage 0 evidence, deployment limits, and required gates are in [the baseline note](baseline.md).

Before moving ownership, investigate the suspected failure paths in the actual reader. The reports about offline availability, persistence during debounce, deferred recovery operations, role changes, comment retry, and LaTeX queue results came from static inspection. Treat them as hypotheses until a focused reproduction establishes current behavior.

Relevant starting points include `Reader.svelte`, `reader/opening.svelte.js`, `reader/collaboration.js`, `project-session.js`, `offline-persistence.js`, `reader/annotations.svelte.js`, `submissions.js`, `latex.js`, `reader/exports.js`, and the offline browser scenarios. Add temporary or permanent focused reproductions as appropriate. Establish what the UI permits while opening, disconnected, hydrated from a local copy, joined, and awaiting durable coverage. Probe the debounce window and deferred rows before declaring a local document empty. Check permissions on reconnect and downgrade. Queue a PDF export and a new edit behind an active LaTeX compilation and compare the actual compiled tree to the requested tree.

Gate each finding on a reproducible behavior trace and the exact source revision. Record whether it is an existing defect, a conservative limitation, or an unsupported scenario. Do not silently promise that the architecture fixes a defect. A confirmed data loss, wrong-document export, or authority bypass is fixed in a separately scoped PR before any owner is moved.

## Stage 1. Fix independently confirmed defects

Give each confirmed defect its own focused change and regression case. Likely candidates include Visual Insert reading the parked Source selection and Git activity describing a conflict stop as an empty transfer. Address an export identity or offline recovery issue only after Stage 0 proves the failure and establishes a safe fix.

These changes have their own acceptance criteria. A later architecture migration must preserve the corrected behavior rather than codifying the previous bug as a compatibility oracle.

## Stage 2. Establish a reader-level compatibility baseline

See the [reader baseline](reader-baseline.md) for reproducible checks and current limits.

Build repeatable traces against the existing full reader before changing ownership. Pin the exact baseline commit and asset revisions. Preserve a separate previous release reference for old-client compatibility. Use the existing e2e deployment setup and fixtures where useful. A restored server backup is appropriate for release qualification involving history, IDs, comments, and assets. It need not be recreated for every small extraction.

Cover opening, editing, undo and redo, Source and Visual switches, review, rendering, export, file operations, desktop and phone layouts, role changes, reconnect, and the confirmed offline behavior from Stage 0. Capture stable full-reader screenshots and intermediate interaction states. Compare stable reference frames against themselves first. Test existing CSS placement, focus, selection, scrolling, keyboard behavior, accessibility relationships, preview locking, and detached windows.

Freeze the Neovim plugin and bundled CLI bridge alongside the browser baseline. Exercise real Neovim buffer edits against the same deployment with a browser peer. Record coordinate conversion, edit and acknowledgment behavior, undo and redo boundaries, capability checks, and reconnect and recovery behavior. Use the existing bridge integration and headless Neovim coverage as a starting point for the [three-client trace](compatibility.md#three-client-editing-trace).

Replace tests that inspect the literal contents of `Reader.svelte` with behavioral tests before moving functions those tests slice out. The current seven-file inventory is `downloads.mjs`, `reader-assistant.mjs`, `reader-comment-fallback.mjs`, `reader-pdf-fixes.mjs`, `reader-preview.mjs`, `reader-races.mjs`, and `workspace.mjs` under `web/tests/unit`. Convert only the source-shape assertions affected by a given move. A refactor should not make a test pass vacuously because its target function moved.

For the data oracle, compare source, stable file IDs, paths, assets, metadata, review records, history behavior, and local persistence keys. Existing records retain their IDs. IDs generated during a trace can be related through a trace-local mapping. Test an upgrade and rollback in the same browser profile, with its IndexedDB, cached shell, service worker and pending submissions intact. Separate two clean profiles are useful for controlled visual comparisons but do not represent a returning user.

Gate on known current behavior being documented, correctness fixes being called out separately, deterministic traces, and no unexplained visual or data changes.

## Stage 3. Introduce a small lifecycle owner

Compose the current opening, collaboration, session, directory, and disposal modules behind a small owner. Let it report opening status, current document metadata and capabilities, source access, subscriptions, and disposal. Preserve existing Svelte rune state where it is effective. Keep the current reader shell and markup. Keep one project opening per page load, matching the existing reload behavior for document identity or capability replacement.

Do not add a generic ports and immutable snapshot framework in advance of a real second consumer. Do not key existing offline records differently during this extraction. Preserve the current identity and access behavior until a separately designed migration proves how old cached work remains discoverable. The editor availability state must reflect the actual established combination of local usability, permission, room connectivity, join completion, recoverability, and server durability.

A controlled close must invalidate old callbacks, stop accepting writes, and flush or report the latest local persistence target before retiring resources. Browser shutdown remains best effort. Deferred operations and failed replay bytes remain recoverable until an explicit recovery decision. Comment drafts remain unconfirmed until authoritative evidence arrives. Keep manual retry and discard behavior unless a separate product change authorizes automatic retries.

Gate on the behavior established in Stage 2, a single lifecycle owner for moved state, same-profile rollback, and no new storage or wire format.

## Stage 4. Extract rendering input and result identity

Before extracting a rendering controller, capture the actual inputs for preview, manual compile, Run, export, and agent operations. Include source and project identity, renderer settings, build preferences, relevant assets and Run outputs. Preserve per-format freshness, cache invalidation, tree deltas, and navigation rules already present.

Require evidence from Stages 0 and 1 for the queued export case. Resolve confirmed failures separately before extracting the affected path. Protected requests must not coalesce across different captured inputs for any engine. Validate the actual compiled tree at the export boundary. Cancellation from one caller must not interrupt unrelated queued or running work. Record `compile_request` and `preview_request` separately. Recheck permission, local execution setting, desktop availability and path validity at the time execution starts. Preserve the current agent guards.

After these invariants are independently tested, wrap existing scheduling behind a small render coordinator and migrate one caller at a time. Keep preview selection separate from the selected editable file. Preserve frame ready handshakes, page identity, and the relation between a displayed projection and its selection messages. Do not deep-copy and hash the entire project on every keystroke. Immutable request identity can reuse stable content digests and renderer tree deltas.

Gate on exact-source export tests, independent cancellation, renderer freshness cases, and existing HTML, PDF, TeXyoN, Quarto and Run behavior.

## Stage 5. Make selection authoritative across both editors

Publish selection from each active surface with a mount token, file and text binding identity, source revision, direction, ranges, and primary range. Commands, Insert, formatting, comments, presence and review consume the active selection. A stale event from a previous mount, file, parse, or text binding is rejected.

Retain the current CodeMirror writer and Loro binding. Do not change tracked-change or anchor transaction semantics in this step. Do not add automatic rebase. Initially require the existing exact base-source precondition for Visual plans. The apply acknowledgment must identify the resulting source and revision before a surface installs it.

Gate on the Visual Insert regression, mode switching, multiple Source selections, Unicode offsets, stale dialogs, remote edits, comments, review selection, and presence. Both editors must agree on the selected source range.

## Stage 6. Extract document behavior from CodeMirror plugins

Characterize the current binding and plugin ordering before moving code. Extract tracked-change planning and comment-anchor following into tested modules while the existing writer still invokes them. Use the following order. Each step keeps the established writer until the comparison passes.

| Step | Responsibility | Evidence required before moving on |
|---|---|---|
| 6a | Tracked-change planning | Compare insertions, deletions and suggestion decisions with the current plugin for each role. |
| 6b | Comment anchors | Compare placements after cut, paste, detach, remote edits and review decisions. |
| 6c | Transaction coordination | Compare exact source, origins and event order. Reject stale plans without mutation and prevent host echoes. |
| 6d | Undo and redo coordination | Compare grouping, restored selections and review cursors across files and modes. Undo must preserve remote edits. |
| 6e | Neovim bridge adapter | Route real Neovim buffer edits and undo and redo through the shared editing core via `librepaper bridge`. Compare acknowledgments, durable effects and recovery with the Stage 2 bridge baseline. |

Extract transaction grouping and undo coordination in Steps 6c and 6d. Keep Loro's `UndoManager` as the engine. Preserve selection cursors and review-anchor metadata handled by `loro-review-undo.js`, Vim grouping, origin exclusions, mode boundaries, and resource destruction order.

Source, Visual and Neovim adapters become clients of the shared editing core. Each translates its native user gesture into a LibrePaper edit intent. LibrePaper validates file and text binding identity, base revision and exact expected source, applies tracking and anchor rules, writes through the established Loro semantics, and returns the authoritative resulting source, revision and selection. Preserve CodeMirror IME and binding behavior while it is the Source surface. Preserve ProseMirror provisional composition and recovery behavior while it is the Visual surface.

In Step 6e, retain the bridge transport, buffer reconciliation, and cache behavior. Route the supported edit and history operations from the bridge adapter through the shared transaction and undo coordination extracted above. Prove that path from a real Neovim buffer through the bundled CLI using the existing session and Loro document. Evidence of session sharing alone leaves this gate open. Keep the bridge’s established stale-edit behavior at its adapter boundary and document how it presents a valid plan to the shared core.

Start with no stale-plan rebase in the shared core. A rebase changes the actual result from the planned result and requires a richer acknowledgment and proof that comments, review, selection and the surface representation all update consistently. Add it only for a demonstrated user need.

Gate every extracted responsibility against the current plugin output and persisted document effects. Test suggestion records, anchor movement, undo and redo, remote updates, offline persistence, IME, and recovery. Before Stage 7, require the Neovim bridge baseline comparison and the three-client trace through the shipped entry points. Equivalent supported operations must have equivalent document effects. At this gate Visual still uses its established writer. Stage 7 moves its writes onto the core.

## Stage 7. Give ProseMirror the shared writer

The Stage 7 plan moved narrow Visual operations onto the shared editing core before expanding to other commands. The hidden CodeMirror view remained during the transition. The [extraction notes](extraction.md#stage-7-move-visual-edits-onto-the-shared-writer) record the operation sequence and its evidence.

The Stage 7 evidence requirements cover exact local edits, stale-plan rejection, cross-file insertions, suggestions and comments, undo boundaries, concurrent changes, and same-profile offline recovery.

## Stage 8. Retire the hidden CodeMirror view

The implementation retired Visual's dependency on a mounted CodeMirror view. Source uses CodeMirror and Visual uses ProseMirror. The shared Loro engine supplies document semantics.

The Stage 8 gate still requires the full Stage 2 reader matrix, selection and editing parity, DOM and screenshot comparisons, the three-client trace with every supported edit and history path in that trace using the shared core, and proof that no Visual operation reads or dispatches through the hidden view. Rollback must preserve the same Neovim bridge cache and browser profile. The implementation retired the view before completing the release evidence, including rollback against the previous released build. [Outstanding release evidence](stage-22.md#outstanding-release-evidence)

## Stage 9. Improve test coverage, reliability and speed

See the [measured results](test-results.md), [test tiers](test-tiers.md), [behavior matrix](test-matrix.md) and [test inventory](test-inventory.md).

Resume with the [post-Stage 10 testing proposals](test-next.md). Start with comments and history together on a real two-author deployment, including restore, trim and reconnect. Minimize anchor seeds 3077 and 3888 first. Seeds 3085 and 3689 still need placement decisions.

The [ten-minute replay report](test-throughput-replay.json) records a successful local run within the existing 10-second cold projection deadline. Repeat the workload on an isolated release runner before using the timings as a performance baseline.

Make it easy to tell which behaviors a green run verified, reproduce failures and get fast feedback on a local change. Use the Stage 2 reader matrix and the three-client trace as starting points. This work can proceed even if Stage 8 retains the hidden view. [Issue #164](https://github.com/LibrePaper/librepaper/issues/164) covers the Chromium scheduling part.

### 9a. Measure the suite and expose gaps

Inventory Rust, web, tool, browser, deployment, database, bridge and platform tests against [the documented commands](../../architecture/building.md#test-suites) and CI jobs. Record each suite's prerequisites, trigger, isolation needs and expected skips. Identify tests that no job runs, tests that run twice and scripts that exit successfully without exercising their subject. Replace source-text searches for deployment tests with explicit discovery rules. Flag new unclassified tests in CI.

Benchmark cold and warm runs on a recorded machine and revision. Separate build, fixture setup, browser startup and test execution. Record wall time, peak memory and intermittent failures. Produce human-readable and machine-readable results that distinguish passes, failures, expected failures, optional skips and missing prerequisites. A missing prerequisite in a required job fails that job. Preserve the first failure on retry, with a reproduction command, logs and relevant browser traces or screenshots.

### 9b. Reduce browser setup and scheduling costs

Fetch pinned assets once. Compare repeated full runs with 1, 2, 4 and 6 workers before selecting a configurable default. Keep a single-worker mode. Schedule long files early, isolate ports, profiles, temporary paths and deployment state, and run timing-sensitive checks without competing workloads. Preserve per-file timeouts, browser selection, LaTeX arguments and failure reports. Verify that every selected file runs exactly once, an injected failure returns a nonzero status and interruption leaves no child processes behind.

Measure the cost of repeated Vite builds and browser launches separately. Pilot shared fixture bundles and a browser process per worker with a fresh context per case. Keep dedicated processes and deliberately reused profiles where restart, crash, native input, persistence or rollback is the behavior under test. Compare results with serial execution and vary test order to detect state leaks.

### 9c. Define local and CI test tiers

Keep existing commands usable during migration. Support selecting a subsystem, affected tests or previous failures. Fall back to broader checks for shared inputs or uncertain dependencies. Treat these as provisional warm-build targets on the reference machine and revise them against the measurements from 9a.

| Tier | Scope | Target |
|---|---|---|
| Focused | Affected unit tests during editing | Under 5 seconds |
| Fast | Deterministic logic and contract tests | Under 1 minute |
| Pull request | Rust, web, types, critical browser and integration paths | Under 5 minutes |
| Full | Ordinary browser and deployment scenarios alongside the standard checks | Under 15 minutes |
| Nightly | Randomized traces, compatibility, recovery and platform combinations | 30–90 minutes |
| Release | Upgrade, rollback, backup and restore, stress and performance qualification | Complete all required scenarios |

Publish which tier exercises each required behavior, including the separate disposable PostgreSQL jobs. Keep high-risk paths in pull request checks. Report any coverage moved to a less frequent tier and explain why.

### 9d. Test document behavior across clients and failures

Map editing, selection, history, anchors, suggestions, permissions, file identity and recovery across the headless core, Source, Visual and Neovim. Link each supported case to executable evidence for local, concurrent and offline operation where applicable. Distinguish unsupported capabilities from untested ones. Replace assertions about implementation text with behavioral checks where the contract is observable.

Extend the existing seeded fuzz tests with property-based and model-based cases. Generate sequences of edits, disconnects, renames, permission changes, undo and reconnect. Check convergence, preservation of peer edits, stable file identity, preservation of acknowledged work and delivery of pending edits exactly once after reconnect. Compare the same supported actions across clients and against the previous release where compatibility is required. Compare exact source, selections, review records and durable results.

Inject failures at known boundaries, including a lost acknowledgment, a browser close before durable coverage, a server restart, storage exhaustion and a late compiler response. Save the seed, fixture, operation order, delivery schedule and observed states. Minimize failing traces, replay them with one command and retain confirmed defects as deterministic regressions.

### 9e. Measure effectiveness and performance

Collect Rust and JavaScript coverage alongside the behavior matrix. Pilot mutation testing on revision checks, permission decisions, persistence acknowledgments and undo boundaries. Investigate surviving mutations and add tests for genuine gaps before setting any coverage threshold. Track duration and intermittent failures over time.

Keep deterministic checks such as edit counts in the fast suite. Measure latency on controlled workers and run sustained throughput and memory benchmarks separately. Preserve existing performance limits while changing the runner.

Gate Stage 9 on a published before-and-after comparison of runtime, peak memory, intermittent failures and executed coverage. Demonstrate that a missing required dependency fails visibly, a generated failure can be replayed and a deliberately introduced behavior regression is caught. Retain serial execution as the fallback if parallel runs lose coverage or introduce unexplained failures.

## Independent and optional work

Git outcome presentation can be fixed independently. The companion's typed internal results, a common Git service, and changes spanning web and desktop need their own value case. Language capability work should begin with a live ProseMirror inventory, then move only demonstrated shared behavior. Keep format-specific parsers and syntax. Remove legacy `paperVisual` only after confirming the shipped caller graph, retaining shared engines. Svelte component decomposition follows stable state ownership. None of these are prerequisites for the lifecycle or shared editor core.

## Rollback and stop conditions

Use one rollback rule. Revert the last change and release the prior compatible build. Test that rollback in the same browser profile with its existing local storage, service worker, cached offline shell and pending work. The old build must open and deliver the pending edits once. Never clear local work to make a rollback pass. Preserve recoverable bytes and reconcile later confirmed server edits. Restore a server backup only for a demonstrated server data incident, with document-scoped repair where possible.

A database migration is the exception. A release refuses a database that holds a migration it does not know, so going back past one means restoring the backup taken before the upgrade, and later edits are lost. Migration `0025` is one past v0.0.105: `web/tests/e2e/workspace-rollback.mjs` cannot pass with that release as the previous binary.

Stop expanding a phase when its owner becomes a forwarding layer, duplicate mutable state grows, an invariant lacks a behavioral test, or a migration needs an unexplained storage or protocol change. Keep the useful completed extractions. The success criterion is lower coupling and safer document behavior, even if the hidden CodeMirror view remains.
