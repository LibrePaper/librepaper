# Workspace extraction notes

The starting point is `1c4fb683e` on `workspace/refactor`, including the offline availability correction. The [Stage 2 baseline](reader-baseline.md) records the comparison procedure.

## Ownership and boundaries

The Reader shell uses `createOpening` in `web/src/lib/reader/opening.svelte.js` for document metadata, role, source and directory permissions, room subscriptions and the current project session. Directory and timeline writes follow the same permission callback. Controlled close blocks edits and late callbacks before awaiting local persistence, returns the flush outcome and retires the room. Browser shutdown remains best effort. The existing unload guard still covers pending work and local failures.

`Editor.svelte` reads directed ranges from the active surface through `activeSelection()`. The snapshot includes mount and surface tokens, a text binding, revision and primary range. Annotation consumers receive just the file and passage. Source Insert resolves Loro cursors after remote edits. Visual Insert checks the mounted pane, selection, revision and exact source. Visual menu commands use ProseMirror. Async clipboard operations recheck the captured target before changing text.

The Source plugin order remains significant. The tracking plugin snapshots the resolved records before the Loro binding writes. The following plugin passes local batches to `planEditBatches` in `track-changes.js` and writes records once against final text. The anchor plugin then invokes `planCommentAnchorFollowing` in `comment-anchor-following.js`, reading the old source and created fragments only for deletions. The existing writer commits the results. Transaction coordination, undo grouping, the Visual dependency on CodeMirror and the Neovim bridge remain in place.

## Rendering callers remain distinct

`web/src/lib/reader/render-identity.js` captures a render input before asynchronous work. `preview-render.js` uses captured source, navigation, main file, format, preferences, execution policy, assets, and Run results. `render-coordinator.js` serializes ordinary preview work and rejects results superseded by navigation or source changes. Preview may show an intermediate result for some formats while a newer request runs. LaTeX normally requires the current source, with an exception for continuous HTML. Compile Now captures the tree at the click and queues manual requests in order. Later edits can supersede publication while the captured build completes. Preview cancellation leaves protected compilations alone.

The agent `preview_request` is handled by `web/src/lib/agent-client.svelte.js` and `Reader.svelte`'s `previewAssistant`. It may fetch an immutable candidate and renders that candidate for diagnostics and output identity. It does not write the candidate into the shared document.

The agent `compile_request` follows `compileForAgent` in `Reader.svelte`. It compiles the requested file from the live project tree. A requested Run goes through the local Run path and checks desktop availability, the Run directory, file identity, current permission, and the owner's current consent. A browser compile requests exact output and rejects a renderer result whose compiled tree differs from the requested tree.

File export runs through `web/src/lib/reader/exports.js`. It captures the current tree and export policy, gathers figures, and may reuse a matching preview. Otherwise it requests exact render output and checks the compiled tree before downloading. Local exports use the desktop renderer where allowed. Run is a separate explicit execution in `Reader.svelte`. It has its own generation and cancellation state, local execution guard, Run directory inputs, and output handling. It must not be collapsed into draft preview or treated as an ordinary compile.

## Rollback and readiness

Rollback follows the same-profile rule in `work-order.md` and the baseline at `1c4fb683e`. Retain the browser profile, IndexedDB, cached shell, service worker, pending submissions, and existing file IDs. The previous compatible build must reopen the project and deliver pending edits once. Do not clear local data to make a rollback work.

Two existing concurrent anchor cases are marked TODO in `anchors-loro.mjs` (seeds 3247 and 3437). Three-client parity for tracked changes, anchors and IME remains unproven. The next proposed change is Stage 6c, which requires a separate comparison of origins, ordering and persisted effects.
