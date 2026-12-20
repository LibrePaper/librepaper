# Workspace extraction notes

The starting point is `1c4fb683e` on `workspace/refactor`, including the offline availability correction. The [Stage 2 baseline](reader-baseline.md) records the comparison procedure.

The sections below record the earlier extraction sequence and results at their stated revisions. See [editing](editing.md), [rendering](rendering.md), and the [Reader ownership audit](reader-ownership.md) for current contracts. [Stage 22](stage-22.md) records combined qualification and outstanding gates.

## Early extraction and retained boundaries

The Reader shell uses `createOpening` in `web/src/lib/reader/opening.svelte.js` for document metadata, role, source and directory permissions, room subscriptions and the current project session. Directory and timeline writes follow the same permission callback. Controlled close blocks edits and late callbacks before awaiting local persistence, returns the flush outcome and retires the room. Browser shutdown remains best effort. The existing unload guard still covers pending work and local failures.

`Editor.svelte` reads directed ranges from the active surface through `activeSelection()`. The snapshot includes mount and surface tokens, a text binding, revision and primary range. Annotation consumers receive just the file and passage. Source Insert resolves Loro cursors after remote edits. Visual Insert checks the mounted pane, selection, revision and exact source. Visual menu commands use ProseMirror. Async clipboard operations recheck the captured target before changing text.

The Source plugin order remains significant. The tracking plugin snapshots the resolved records before the Loro binding writes. The following plugin passes local batches to `planEditBatches` in `track-changes.js` and writes records once against final text. The anchor plugin then invokes `planCommentAnchorFollowing` in `anchors.js`, reading the old source and created fragments only for deletions. The existing writer commits the results.

Stage 6c extracted transaction coordination. The core checks the file and text binding, base revision, and exact source before applying a plan. It owns commit ordering and origin handling so an accepted local write does not echo back to its host. Source keeps its CodeMirror binding and plugin ordering. Visual kept its established writer and hidden CodeMirror view through Stage 6e.

Stage 6d extracts history coordination around Loro's existing `UndoManager`. Grouping remains synchronous with the edit or history command. The binding restores a selection only for the active text container when Source owns the caret. Review cursor repair runs in a microtask after history changes, even when a code file is active. Tests compare Vim grouping, mode boundaries, origin exclusions and peer edits through undo and redo.

Stage 6e routes Neovim edits and history through that coordination. The bridge keeps transport, reconciliation, cache, and its revisioned UTF-8 byte range policy. The adapter resolves incoming byte ranges against revision history, returns established stale-edit errors when recovery is required, and presents a fresh UTF-16 plan against the current binding, revision, and exact source. The core rejects stale plans before mutation. A rename preserves the text binding. A new text container invalidates the old revisions even when the source is identical. A synchronous RPC group captures review cursors before the edit so undo can restore a deleted suggestion.

## Rendering callers remain distinct

`web/src/lib/reader/render-identity.js` captures a render input before asynchronous work. `preview-render.js` uses captured source, navigation, main file, format, preferences, execution policy, assets, and Run results. `render-coordinator.js` serializes ordinary preview work and rejects results superseded by navigation or source changes. Preview may show an intermediate result for some formats while a newer request runs. LaTeX normally requires the current source, with an exception for continuous HTML. Compile Now captures the tree at the click and queues manual requests in order. Later edits can supersede publication while the captured build completes. Preview cancellation leaves protected compilations alone.

The agent `preview_request` is handled by `web/src/lib/agent-client.svelte.js` and `Reader.svelte`'s `previewAssistant`. It may fetch an immutable candidate and renders that candidate for diagnostics and output identity. It does not write the candidate into the shared document.

The agent `compile_request` follows `compileForAgent` in `Reader.svelte`. It compiles the requested file from the live project tree. A requested Run goes through the local Run path and checks desktop availability, the Run directory, file identity, current permission, and the owner's current consent. A browser compile requests exact output and rejects a renderer result whose compiled tree differs from the requested tree.

File export runs through `web/src/lib/reader/exports.js`. It captures the current tree and export policy, gathers figures, and may reuse a matching preview. Otherwise it requests exact render output and checks the compiled tree before downloading. Local exports use the desktop renderer where allowed. Run is an explicit execution coordinated by `Reader.svelte`, with generation and cancellation in `run-lifecycle.js` and saved preview state in `run-preview.svelte.js`. It keeps its own local execution guard, Run-directory inputs, and output handling.

## Rollback and readiness

Rollback follows the same-profile rule in `work-order.md` and the baseline at `1c4fb683e`. Retain the browser profile, IndexedDB, cached shell, service worker, pending submissions, and existing file IDs. The previous compatible build must reopen the project and deliver pending edits once. Do not clear local data to make a rollback work.

The concurrent anchor cases for seeds 3247 and 3437 were TODOs in the runs below and became required assertions in Stage 10. [Follow-up evidence](test-next.md)

## Stage 6 comparison with the Stage 2 baseline

The transaction trace compares the bound writer and headless path for source, origins, event order, review rows and comment anchors. The history tests compare grouping and directed selection restoration. The old binding tried to apply a long file’s selection to a shorter file. The new binding keeps the shorter file’s caret and repairs the other file’s review spans on redo.

The [baseline](reader-baseline.md) used two browser profiles and headless Neovim in one room. Run `web/editors/bridge.integration.test.mjs` with `LIBREPAPER_TEST_BINARY` and `LIBREPAPER_TEST_BRIDGE_CLI` pointing to a build with the embedded bridge. Set `LIBREPAPER_PREVIOUS_BRIDGE_CLI` to the previous bundled executable for rollback. The bridge takes each managed buffer edit through `createEdits`, `history.runRpc` and `submitEditTransaction`. Its history commands share the same document manager.

- Source, Visual and Neovim each undid and redid a local edit while retaining peer text. The signed-in reader could not open a writable bridge. The offline edit survived reconnect.
- The multibyte replacement checked the authoritative text and revision. To reproduce delayed notification deterministically, the harness retained the older buffer revision and text for one outgoing edit. The real bridge rejected the overlap. The plugin recovered the local draft alongside the peer’s longer UTF-8 replacement. A changed text container blocks replay and keeps the draft available to copy.
- Source inserted a tracked passage. A second CLI placed a comment inside it. Neovim deleted the passage, undid, redid and undid again. The pre-adapter CLI left the deleted comment collapsed at the old position. The candidate detached it. Each saved snapshot had the expected review rows, comment ID, status and range, and exact source without suggestions. A fresh cache after server restart reproduced the restored records.
- The prior bundled executable reopened the candidate project using the same database, browser profile and Neovim cache. The browser and CLI recovered the expected source and the CLI retained the file ID and path. Separate offline tests covered role downgrade, restoration and revocation.
- Native X11 IBus Anthy passed repeated commits, cancellation and peer insertion and deletion recovery in Typst, Markdown, LaTeX and Quarto. The earlier Typst peer undo timeout did not recur in the isolated probes. Its cause remains unconfirmed.

Astra and Claude Fable reviewed the Stage 6 steps independently before integration.

## Stage 7. Move Visual edits onto the shared writer

- Stages 7a–7c moved single-line insertion first, followed by single-range replacements and deletions, isolated commands, and multi-range edits including formatting. The transaction traces compare exact source, origins, review records and comment anchors.
- Stage 7d moved Visual edit snapshots and history to the session. The writer checks the current mount and text binding, revision and exact base source. The pane and hidden CodeMirror mirror must agree with the session source before the corresponding edits proceed.
- Stage 7e moved Visual Insert into a shared batch across the active file and existing auxiliary files. It validates each file before writing and groups the text edits as one undo step. It defers comment anchor commits until the text writes are complete because their excluded origin can split the open undo group. The next Visual undo boundary survives file switches.
- Stage 7f added snippet expansion in detached CodeMirror state. Visual submits the resulting source changes through the same batch and carries the snippet selection and effects to the mirror.
- Stage 7g extends the batch to external Visual edits. Search and outline moves submit replacements through the shared writer for active and offscreen files. Each call edits one file in its own undo step. Visual bibliography import plans all items before writing. It groups registration and additions to an existing bibliography in one undo step and maps the directed selection when registration changes the active file. A new bibliography still uses the project file creation path. These commands isolate undo boundaries. After the shared writer commits, the active mirror receives a Loro sync annotation and a history exclusion so its dispatch does not write the changes back or add another undo step.

In the Stage 7g browser run, Visual Zotero import preserved the selection, tracked edits in both files and undid them together. The Insert browser suite passed, and type checking reported no errors or warnings. The affected unit and integration run passed 173 tests with the two existing anchor TODOs.

The staged checks exercised tracked formatting, cross-file Insert and snippet undo, peer edits and presence, review and preview in four formats, and offline reload and convergence. Native X11 IBus Anthy covered repeated commits, follow-up input, undo, cancellation and peer insertion and deletion in Typst, Markdown, LaTeX and Quarto. Two waits timed out during parallel deployments. The Markdown test waited for provisional IME text. In the LaTeX test, Undo removed only the last character of the typed word. Both passed on rerun with the same assertions and timeouts. The cause remains unknown.

Stage 7 still mounted the hidden CodeMirror view for mirror and snippet state, matching guards, and view-dependent selection, presence and lifecycle behavior. The current Visual path runs with that view unmounted. Stage 8 release evidence still calls for the full Stage 2 reader matrix, DOM and screenshot comparisons, the shared-core three-client trace and same-profile rollback with the existing Neovim cache.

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
