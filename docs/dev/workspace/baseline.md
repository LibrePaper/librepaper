# Stage 0 findings

The probes recorded here used dev commit `8b6897832975b003ad35dd8216785f472f6e0b7f`. Deployment checks used the installed LibrePaper v0.0.105 server and CLI with temporary PostgreSQL 17 databases, Chromium profiles, and Neovim caches. The pdfLaTeX mirror was pinned to `30a22f7f63180e997f0dcbbc0215d563cf2cc20b8c8b934055fe8b805d80aa0b`. The Stage 2 reader baseline must use the corrected behavior.

## Findings

**Recovery.** A seeded legacy shallow-copy case lost a dependent edit when its “hello” dependency was unavailable during replay. The record was lost after another file was persisted and reopened. Supplying “hello” at join produced “!hello”. Separately, an incomplete terminal doc-rows response during hydration made the session appear empty and discarded stored data. Relevant code is in `web/src/lib/offline-persistence.js` and `web/src/lib/project-session.js`. These loss paths were reproduced under seeded legacy or deliberately incomplete server conditions. Their frequency in healthy sessions is unknown.

An edit during the persistence debounce was reported pending but not at risk before another reader could find its record. Controlled leave flushed and recovered it. Forced process termination was not tested. The debounce/status path also needs a focused fix and regression test.

**PDF identity.** With request A active, export request B and render request C returned C's compiled tree to B's callback, and the downloaded bytes matched C. Relevant code is `web/src/lib/latex.js` and `web/src/lib/reader/exports.js`. This demonstrates a concurrent-renderer interleaving. Its frequency through ordinary menus is unknown. TeXyoN has a separate queue branch.

**Visual Insert.** After selecting Alpha in Source and `target` in Visual, the Insert component API used the parked Source selection and returned success with `INSERT **bold** target omega.`. Relevant code is `web/src/components/Editor.svelte`. The probe called the same component API as the Reader menu.

**Availability and authority.** With the deployed room socket closed and new sockets blocked while HTTP remained available, an edit at 500 ms worked. After four seconds the editor disappeared and remained absent after same-profile reload. Restoring the room restored the early edit. `web/src/lib/room.js`, `web/src/lib/project-session.js`, and `web/src/components/Reader.svelte` contain the related disconnect and editor availability paths. The existing offline reload test uses a synthetic join. A simulated downgrade from editor to commenter after disconnect changed capability and sent no outgoing frames. Recovery under a new account or server-side authorization change was not tested.

The actual comment room path fell back to HTTP. Failure retained the draft ID and error, and retry success cleared it. No retry defect was established. Source, ProseMirror, review undo, current Insert cases, and bridge acceptance with headless Neovim and a browser peer passed. The bridge run covered undo and redo preserving peer text. Three-client parity for tracked changes, anchors, or IME remains unestablished.

## Required before Stage 3

1. Add separate regression tests and fixes for deferred recovery, PDF output identity, Visual Insert selection, and debounce-window durability/status. Recovery must retain both edits until the missing dependency returns. Export must return exact requested output or explicitly retry. Insert must use the active surface and reject stale targets. The debounce case must report durability consistently with whether another reader can recover the edit.
2. Preserve the narrow lifecycle proposal and document corrected behavior as part of the later Stage 2 baseline. Do not treat observed defects as compatibility behavior.
3. Establish deterministic Stage 2 reader traces against a pinned commit and asset revisions. Cover same-profile persistence and rollback, confirmed offline behavior, role changes and reconnect, rendering and export, and stable visual and intermediate states.
4. Freeze and compare the Neovim plugin and bundled CLI bridge against the same deployment with a browser peer. Record supported edit and undo behavior. Keep tracked-change, anchor, and IME parity gaps explicit.
5. Replace source-shape tests only where later moves affect them. Gate Stage 3 on documented current behavior, separate correctness fixes, deterministic traces, and no unexplained visual or data changes.

The probes do not establish ordinary-session frequency for the seeded recovery and renderer interleavings, forced-termination recovery, authorization changes under a new account, or full three-client feature parity. Deployment results used the installed v0.0.105 server and CLI. Repeat them with the candidate binary before migration.
