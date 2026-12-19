# Workspace extraction notes

The starting point is `1c4fb683e` on `workspace/refactor`, including the offline availability correction. The [Stage 2 baseline](reader-baseline.md) records the comparison procedure.

## Ownership and boundaries

The Reader shell uses `createOpening` in `web/src/lib/reader/opening.svelte.js` for document metadata, role, source and directory permissions, room subscriptions and the current project session. Directory and timeline writes follow the same permission callback. Controlled close blocks edits and late callbacks before awaiting local persistence, returns the flush outcome and retires the room. Browser shutdown remains best effort. The existing unload guard still covers pending work and local failures.

`Editor.svelte` reads directed ranges from the active surface through `activeSelection()`. The snapshot includes mount and surface tokens, a text binding, revision and primary range. Annotation consumers receive just the file and passage. Source Insert resolves Loro cursors after remote edits. Visual Insert checks the mounted pane, selection, revision and exact source. Visual menu commands use ProseMirror. Async clipboard operations recheck the captured target before changing text.

The Source plugin order remains significant. The tracking plugin snapshots the resolved records before the Loro binding writes. The following plugin passes local batches to `planEditBatches` in `track-changes.js` and writes records once against final text. The anchor plugin then invokes `planCommentAnchorFollowing` in `comment-anchor-following.js`, reading the old source and created fragments only for deletions. The existing writer commits the results.

Stage 6c extracts transaction coordination. The core checks the file and text binding, base revision, and exact source before applying a plan. It owns commit ordering and origin handling so an accepted local write does not echo back to its host. Source keeps its CodeMirror binding and plugin ordering. Visual keeps its established writer and hidden CodeMirror view through Stage 6e.

Stage 6d extracts history coordination around Loro's existing `UndoManager`. Grouping remains synchronous with the edit or history command. The binding restores a selection only for the active text container when Source owns the caret. Review cursor repair runs in a microtask after history changes, even when a code file is active. Tests compare Vim grouping, mode boundaries, origin exclusions and peer edits through undo and redo.

Stage 6e routes Neovim edits and history through that coordination. The bridge keeps transport, reconciliation, cache, and its revisioned UTF-8 byte range policy. The adapter resolves incoming byte ranges against revision history, returns established stale-edit errors when recovery is required, and presents a fresh UTF-16 plan against the current binding, revision, and exact source. The core rejects stale plans before mutation. A rename preserves the text binding. A new text container invalidates the old revisions even when the source is identical. A synchronous RPC group captures review cursors before the edit so undo can restore a deleted suggestion.

## Rendering callers remain distinct

`web/src/lib/reader/render-identity.js` captures a render input before asynchronous work. `preview-render.js` uses captured source, navigation, main file, format, preferences, execution policy, assets, and Run results. `render-coordinator.js` serializes ordinary preview work and rejects results superseded by navigation or source changes. Preview may show an intermediate result for some formats while a newer request runs. LaTeX normally requires the current source, with an exception for continuous HTML. Compile Now captures the tree at the click and queues manual requests in order. Later edits can supersede publication while the captured build completes. Preview cancellation leaves protected compilations alone.

The agent `preview_request` is handled by `web/src/lib/agent-client.svelte.js` and `Reader.svelte`'s `previewAssistant`. It may fetch an immutable candidate and renders that candidate for diagnostics and output identity. It does not write the candidate into the shared document.

The agent `compile_request` follows `compileForAgent` in `Reader.svelte`. It compiles the requested file from the live project tree. A requested Run goes through the local Run path and checks desktop availability, the Run directory, file identity, current permission, and the owner's current consent. A browser compile requests exact output and rejects a renderer result whose compiled tree differs from the requested tree.

File export runs through `web/src/lib/reader/exports.js`. It captures the current tree and export policy, gathers figures, and may reuse a matching preview. Otherwise it requests exact render output and checks the compiled tree before downloading. Local exports use the desktop renderer where allowed. Run is a separate explicit execution in `Reader.svelte`. It has its own generation and cancellation state, local execution guard, Run directory inputs, and output handling. It must not be collapsed into draft preview or treated as an ordinary compile.

## Rollback and readiness

Rollback follows the same-profile rule in `work-order.md` and the baseline at `1c4fb683e`. Retain the browser profile, IndexedDB, cached shell, service worker, pending submissions, and existing file IDs. The previous compatible build must reopen the project and deliver pending edits once. Do not clear local data to make a rollback work.

Two existing concurrent anchor cases are marked TODO in `anchors-loro.mjs` (seeds 3247 and 3437). Before Stage 7, compare the Stage 6c–6e changes with the Stage 2 baseline and record the three-client trace. Compare exact source, origins, event order, grouping, selections, review records, and anchor placement, including persisted effects after reopen.

## Stage 6 comparison procedure

- Run the expanded `web/editors/bridge.integration.test.mjs` against an isolated deployment using the real bundled `librepaper bridge` and the headless Neovim plugin. Compare its acknowledgments and durable effects to the [Stage 2 bridge baseline](reader-baseline.md). Sign in separately with a read-only account for the capability check.
- Edit from the browser and Neovim, including multibyte UTF-8 text. Check that Neovim undo and redo preserve the peer's insertion. Simulate a delayed notification by holding the managed buffer at its older revision and text, then exercise the real stale RPC rejection and authoritative buffer recovery. Compare exact browser source and persisted source after reopen.
- Record native Anthy composition in Typst, Markdown, LaTeX, and Quarto, including a browser peer's edits and the source and history effects of committing or canceling composition. Run on a graphical session with Anthy and the browser's input method integration enabled. Enable the trial Visual formats where required. The native X11 IBus Anthy run passed in all four formats, including repeated commits, cancellation and remote insertion and deletion recovery.

## Verification at 89db5d742

The same-profile previous → candidate → previous deployment preserved text and file IDs. Mixed versions converged after independent edits and reconnect. Offline edits survived reload, role downgrade withheld pending bytes until edit access returned, and revocation prevented replay. The desktop, phone and File menu frames matched the release references byte for byte.

The tracking fixtures compare author and tracking modes against sequential planning. For initially empty review records, writing the batch to Loro and importing its snapshot produced the expected source and review rows. The anchor tests now pass planned edits through the remote index and tracked deletion fixtures, including acceptance and rejection by another session. The Neovim bridge and browser converged on a live deployment.

The Visual trial build preserved exact Typst and Markdown source through editing, switching surfaces, undo and reopening. Ordinary typing and completed composition both check the writer's resulting source and revision. The composition tests use synthetic events. They do not establish native IME parity.

## Review decisions through 5970a4a67

Claude Fable and high-effort Astra independently reviewed the combined changes at `d868bf376`. Their findings led to the following corrections.

- Controlled close checks actual persistence coverage. If the latest edits are still exposed, the reader blocks new writes, keeps listening for durability receipts and shows the unsaved-edits message. It skips the reload. Page teardown still retires the room.
- The desktop client rechecks permission after encoding the request, immediately before submission. Run preserves the reason for denial. An export can reuse only a delivered frame carrying the matching source identity. Showing an old Run invalidates that reuse.
- Compile Now keeps separate captures in order. Coalescing them would violate the Stage 4 requirement for different explicit inputs. A pane change can cancel its own manual work, including an active desktop job. Exact exports and agent jobs keep their captured LaTeX engine and build artifacts. A bookkeeping-only source generation change can still publish a manual LaTeX result after the live digest and view are rechecked.
- The Visual writer acknowledges source and revision through the IME adapter. A proposed additional presence cleanup on file switch would duplicate the existing CodeMirror ephemeral plugin's destruction hook, which clears the cursor and user keys. The mount guard stays in place to protect newer selections.

At `5970a4a67`, type checking reported no errors or warnings. The affected unit and integration run passed 220 tests with the two existing TODOs. All 11 browser suites passed. Deployment checks covered the four Visual review formats, trial builds, the bridge, agent compilation, preview, history, layout, pop-out windows and the offline scenarios above. The Typst peer undo assertion timed out once during parallel deployments and passed in an isolated rerun with the same assertion and timeout. Its cause remains unconfirmed.
