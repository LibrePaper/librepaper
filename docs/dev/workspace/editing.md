# Editing in a shared document session

This chapter specifies how the workspace edits one project file through Source, Visual, and Neovim. It belongs beside [the workspace overview](README.md), [sessions](session.md), [rendering](rendering.md), [languages](languages.md), [compatibility](compatibility.md), and [Git](git.md). Those chapters own layout, session lifecycle, output, language support, compatibility policy, and repository workflow. This chapter owns document state, selection, edit authority, and the transition away from a hidden source editor. The [workspace work order](work-order.md) governs the sequence and release gates. Source, Visual, and Neovim are required first-class clients of the editor-independent LibrePaper editing core over Loro. CodeMirror remains the Source editor, ProseMirror remains the Visual editor, and Neovim connects through the CLI editor bridge. LibrePaper owns commands, transactions, tracked changes, comment anchors, undo and redo coordination, and presence. The existing Loro `UndoManager` remains the sole history engine for each Loro document. The plan shares editing operations across the browser and the headless bridge. It changes no wire protocol, persisted project format, Loro container layout, or server contract.

## Current path and the fault line

`web/src/components/Editor.svelte` owns a CodeMirror `EditorView`, caches an `EditorState` per file and Loro document, and uses the pinned `loro-codemirror` binding described in `docs/dev/loro-codemirror.md`. The binding projects Loro text into CodeMirror, writes user transactions back, and restores selection during undo. `web/src/lib/loro-review-undo.js` adds review anchors to that history. The editor also handles tracked changes, comments, presence, diagnostics, bibliography, insert dialogs, and file changes. `web/src/lib/visual-markup/view/visual-editor.ts` contains a CodeMirror visual layer, but `Editor.svelte` uses the ProseMirror pane for its current visual editing path.

`web/src/components/ProseMirrorPane.svelte` supplies the current visual editor through `web/src/lib/prosemirror-v2/`. It receives the CodeMirror view as `target`. It reads `target.state.doc`, dispatches planned source changes through `target.dispatch`, and mirrors source updates back into its own document. CodeMirror stays mounted behind the pane, including while ProseMirror owns the caret. `Editor.svelte` proxies the source ephemeral store so the hidden CodeMirror blur cannot delete presence while the visual pane is focused. Keep that guard until the visual pane no longer depends on the hidden view. This arrangement makes an editor view carry document authority that belongs to neither visible surface.

One active selection is required within the browser controller. Consider `Alpha **bold** target omega.`. The user selects source range `[0, 5)`, then changes to Visual and selects `target`, which maps to source range `[15, 21)`. Inserting `INSERT` must produce `Alpha **bold** INSERT omega.`. If Insert still reads the parked CodeMirror selection, it replaces `Alpha`. The same stale selection can attach a comment to the wrong text or place a generated snippet in the wrong paragraph. A visible surface must publish its selection to shared state before any toolbar, menu, dialog, or keyboard command captures a target. The parked surface may remember a private viewport and caret for returning to it, but its caret has no command authority.

The CLI editor bridge in `web/editors/bridge.mjs` already opens the shared `createProjectSession` with its own authenticated socket and disk persistence. Neovim edits currently reach `web/editors/edits.mjs`, which resolves revisioned byte ranges, writes Loro text, and manages its own Loro undo integration. The Stage 6 migration routes actual bridge edit and history operations through the extracted core.

## Ownership

Introduce a headless `DocumentSession` for one open project session and its editable file bindings. It wraps the existing session and Loro document. It owns file lookup by Loro container ID, source snapshots, Loro subscriptions, edit transaction submission, undo manager lifetime, review metadata, remote presence, and per-file state. It runs in both the browser and the packaged CLI editor bridge. Its editing modules stay free of DOM APIs, Svelte, CodeMirror, ProseMirror, UI messages, browser persistence, and bridge transport or filesystem imports. A file path is a display and lookup value. The Loro text container ID, scoped to its owning Loro document, remains the write identity even across a rename.

`EditorController` is the single command and focus coordinator for an active `DocumentSession`. It owns the active file, active surface ID, one authoritative source selection, mode changes, `editAvailability`, captured Insert targets, and dispatch of edit plans. It refuses commands from a detached surface or a file that is no longer active. It publishes source selection to review, presence, and UI consumers. It asks the surface to focus and reveal after an accepted edit, rather than moving a hidden view. `editAvailability` reports whether the active range can be mapped and edited, with a reason when it cannot. Toolbars and menus consume that answer before enabling an action.

Each `EditorSurface` adapts one visible editing implementation. A source adapter wraps CodeMirror. A visual adapter wraps ProseMirror. Surfaces render a session snapshot, report source-addressed selections and user edit intents, and apply controller acknowledgments. A surface can be mounted or parked without changing document ownership. A parked surface cannot submit an edit or selection. This contract lets source mode keep its familiar editing behavior while removing CodeMirror as the visual pane's data bus.

The types below describe ownership and validation for the internal API. The token is local to the runtime owning the session. Raw Loro handles stay behind `DocumentSession`.

```ts
type FileRef = {
  sessionToken: object;
  fileId: string;
  path: string;
  containerId: string;
};
type SourceRange = { anchor: number; head: number; assoc?: -1 | 1 };
type Selection = {
  file: FileRef;
  primary: SourceRange;
  ranges: readonly SourceRange[];
  revision: number;
  surfaceId: string;
  mountToken: object;
};
type SourceEdit = { from: number; to: number; insert: string; expected: string };
type EditIntent = {
  files: readonly {
    file: FileRef;
    baseRevision: number;
    baseSource: string;
    source: string;
    changes: readonly SourceEdit[];
  }[];
  selectionAfter?: Pick<Selection, 'primary' | 'ranges'>;
  isolateUndo?: boolean;
  origin: 'typing' | 'paste' | 'format' | 'insert' | 'review';
};
type EditResult =
  | { accepted: true; snapshots: readonly (SourceSnapshot & { file: FileRef })[]; selection?: Selection }
  | { accepted: false; reason: string };
type SourceSnapshot = { source: string; revision: number };
interface EditorSurface {
  id: string;
  attach(controller: EditorController, file: FileRef, mountToken: object): void;
  render(snapshot: SourceSnapshot): void;
  readSelection(): readonly SourceRange[];
  setSelection(ranges: readonly SourceRange[]): void;
  reveal(range: SourceRange): void;
  focus(): void;
  detach(): void;
}
interface EditorController {
  activate(surfaceId: string, mountToken: object, file: FileRef): void;
  publishSelection(selection: Selection): void;
  editAvailability(command: string): { allowed: boolean; reason?: string };
  captureInsertTarget(): AnchoredTarget | null;
  submit(context: Pick<Selection, 'file' | 'surfaceId' | 'mountToken' | 'revision'>, intent: EditIntent): EditResult;
}
interface DocumentSession {
  snapshot(file: FileRef): SourceSnapshot;
  transact(intent: EditIntent): EditResult;
  capture(file: FileRef, ranges: readonly SourceRange[]): AnchoredTarget;
  undo(): EditResult;
  redo(): EditResult;
}
```

The controller accepts a selection or edit event only when the surface ID, mount token, owning session, file ID, text container ID and source revision match the active binding. A remount receives a fresh mount token. A new parse carries the source revision it maps. A file without a bound text container cannot submit editing events. The controller stores a Loro cursor for each endpoint where a target must survive asynchronous work or remote edits. Ordinary immediate commands can use source offsets tied to a snapshot revision. CodeMirror may have multiple ranges, so the source adapter publishes all of them with one primary range. Commands that support multiple ranges retain them. A visual adapter that supports only one range must explicitly collapse on activation or report unavailable for a command that needs all ranges. It must not leave hidden secondary ranges able to edit. When a mode changes, the outgoing surface publishes its final selection, the controller maps that source range into the incoming surface, and only then does the incoming surface become command active. If mapping cannot represent the range, the incoming surface reveals the corresponding source block or reports that the action is unavailable. It never silently falls back to an earlier caret.

## Neovim bridge adapter

The browser controller owns browser focus and mode switching. Neovim owns its buffers, window focus and cursor behavior, and sends edits through the existing CLI RPCs. The bridge owns authentication, transport, disk persistence, file and revision lookup, byte range conversion, and buffer snapshot and acknowledgment delivery. The bridge checks the project write capability before entering write paths and uses the shared core to validate the live file binding, expected source, and edit plan. Server authorization remains in force. The existing stale range handling can resolve a request against current source before submission. If a safe range cannot be established, the adapter follows the current rejection and draft recovery path.

RPC ranges use UTF-8 bytes. The bridge converts them against the relevant source snapshots to produce the shared UTF-16 plan. Keep the existing revision and byte units in replies and notifications. Remote updates and accepted edits continue to update the buffer through the adapter, with echo suppression. Keep the existing Neovim undo and redo keys on managed buffers connected to bridge commands. Route those commands through shared undo coordination. Each replica retains its own Loro undo history. Preserve the bridge’s zero merge interval and one undo step per edit RPC. Neovim buffer history carries no document authority. The proposal adds no Neovim UI features or VS Code plugin.

## Source coordinates and visual mapping

The session and controller speak source UTF-16 offsets, matching the existing CodeMirror and Loro cursor path. A source selection includes direction through `anchor` and `head` and, where a collapsed caret touches markup, association. The visual surface owns a mapping between ProseMirror positions and source offsets for its current parse. That map carries its source revision. `web/src/lib/prosemirror-v2/review-map.js` already demonstrates source to visual fitting for review decorations. Selection and edit mapping need explicit round trips, including marks, hidden syntax, opaque objects, and boundary affinity. A displayed character range may cross several source spans. A visual command must return either a complete source range or a guarded edit plan. It cannot guess by subtracting rendered lengths.

On each visual selection event, convert ProseMirror anchor and head to source endpoints using the current parse and record the result in the controller. On a source to visual transition, map the controller range into ProseMirror positions with the requested edge association. On a visual to source transition, use the controller's latest source range. For a selection inside `**bold**`, the source range may include only the letters while formatting commands deliberately expand to delimiters. That expansion belongs to the format planner. For a hidden comment marker or an opaque table, the mapper may return an unrepresentable result. The controller can offer source editing at that range and leave the document untouched.

The visual parser's snapshot and mapping must be updated together. A selection event from a previous parse revision is discarded and the surface is asked to remap against the current source. Source edits received from another collaborator transform the active selection through Loro cursors, then refresh the visible surface. CodeMirror and ProseMirror can keep their own ephemeral DOM selection while rendering. Only the controller selection is read by toolbar commands, Insert, comment creation, and presence publication. `web/src/lib/visual-presence.js` remains the presence serializer. Its producer changes from the pane or hidden editor to the controller's active selection.

## Edit transactions

All user edits submit a plan through `DocumentSession.transact`. The browser controller validates its active mount and the bridge validates its active project and file binding before submission. Every affected file carries its owning session, file ID, text container ID, base revision, exact expected source, structured changes, and planned source. The intent also carries its origin and any resulting directed selection. Revalidate the file and text binding before writing. Reject any stale revision, exact-source mismatch, or path that now names a different container. Anchored targets may be resolved to plan a new edit against the current snapshot. A submitted stale plan is rejected as a whole, including when the remote edit falls outside its ranges. Keep the visual draft available for recovery.

Keep the existing ProseMirror plan contract from `prosemirror-v2/view.js` and `ProseMirrorPane.svelte`. Check that editing is permitted and no host apply is in progress. Require a string `baseSource` equal to the authoritative source and an array of `changes`. Require integer, in-bounds, nonoverlapping ranges, string inserts and exact matching `expected` slices. Reconstruct the result by applying the changes in descending source order and require it to equal the string `source`. An empty change list succeeds only when the planned source equals the base source and does not open an undo group. For a nonempty plan, preserve `isolateUndo` and the current manager's preceding isolated-edit boundary. Begin the group when either requires it, close it in a finally block, and retain isolation for the next write only when requested. Keep the host echo guard around the write. A successful acknowledgment identifies the authoritative resulting source and revision for every affected file and carries the resulting selection when available. Preserve the ProseMirror gateway's post-apply equality check against `plan.source` before the pane installs the accepted result. A tracking or anchor path whose resulting source violates that contract remains on the existing path until equivalent behavior is demonstrated.

The session records a coherent logical user action with the existing Loro origin and undo semantics. That grouping does not claim atomic persistence across files or a new storage transaction. It preserves review records, tracked change planning, anchor mapping, and the exclusions already used for directory, anchor, line ending, and prune origins in `Editor.svelte`. It preserves the review undo facade in `loro-review-undo.js` while moving its lifecycle out of `EditorState`. A multi-file Insert plan validates all file identities and edits before the first write. Its visible file and auxiliary file changes belong to the same logical undo action. The controller applies the returned selection after the accepted commit and tells the active surface to reveal it. A plan rejected during validation has no write and does not move selection. A mismatch detected after dispatch requires reconciliation against the live document. Preserve the draft and never retry the operation blindly.

Source typing can initially pass through a CodeMirror adapter that translates a CodeMirror transaction into the shared plan. Remote and session commits flow back as render updates marked as external, so the adapter does not submit them again. Visual editing continues to use the existing planners in `web/src/lib/prosemirror-v2/`, including `replace-range.js`, mark handling, and review checks. The visual adapter sends their source edits to the session directly. The controller owns the guard against a second submission from a host echo. `Editor.svelte` becomes composition and UI wiring rather than the place where an invisible view is used as the write gateway.

Undo and redo are commands on the session. They apply through the existing Loro `UndoManager` for the Loro document, restore directed source selection through the existing cursor metadata, and publish the resulting snapshots. Preserve review-anchor metadata, Vim grouping, origin exclusions, and teardown order. The visual surface maps that selection back into its document. Mode changes place the same undo boundary currently used in `Editor.svelte`, so an edit before a switch does not accidentally merge with one after it. Review accept and reject remain document operations with their existing origins and anchor effects. No surface keeps an independent authoritative history.

The source adapter retains CodeMirror's current IME transaction and binding semantics while it is the active source surface. The visual adapter owns provisional composition text privately until its planner can submit a complete source edit. While composing visually, preserve the current IME path for remote snapshots. The composition adapter can produce a new plan against its latest authoritative source when its existing composition mapping deems that safe. The shared writer still requires the exact base source and revision on that new plan. If a concurrent edit crosses the composition range, preserve the draft and offer the current recovery path from `ProseMirrorPane.svelte`. A mode or file switch first finishes or cancels the composition according to the active surface's established behavior, then transfers selection. The visual adapter does not publish half-composed text to Loro. Where the reader permits offline editing, it still writes to the same local Loro document and existing persistence path in `web/src/lib/offline-persistence.js`. Reconnection imports remote changes through the session subscription, with the same validation and selection transformation as any other remote batch.

## Migration and exit

Follow stages 5 through 8 of the [workspace work order](work-order.md), after establishing the reader baseline and isolating any confirmed defects.

1. Publish source-addressed selection first. Introduce the controller facade while CodeMirror and its existing Loro binding remain the writer. Have each surface publish its active selection and transfer that selection on mode switches. Once both publishers are in place, route Insert, formatting, comments, presence, review selection, and toolbar state through the controller. Keep tracking and anchor transaction semantics in place. Cover the `Alpha **bold** target omega.` regression and require Insert to replace `target`.
2. Characterize the binding and plugin order. Extract tracked-change planning and comment-anchor following into editor-independent modules while the current writer still invokes them. Compare suggestion records, anchor movement, and persisted effects at each extraction. Then extract transaction grouping and undo coordination with the existing Loro manager, review metadata, selection cursors, Vim grouping, origin exclusions, mode boundaries, and resource destruction order. Preserve both editors' IME and recovery behavior.
   By the end of Stage 6, route actual Neovim buffer edits and undo and redo through the extracted core via the CLI editor bridge. Establish parity through the real Neovim client before Stage 7 starts.
3. Route one narrow Visual operation through the shared writer. Expand operation by operation after proving equivalent source, Loro identities, tracking, anchors, undo grouping, selection, presence, collaboration, offline persistence, and recovery. Move snapshot reads to the session. Keep the hidden CodeMirror view until all Visual reads and writes use the shared core.
4. Retire the hidden view after real Neovim edit parity, the full reader matrix, and visual comparisons pass. Remove the CodeMirror `target` from `ProseMirrorPane.svelte`, its view-state bus, every Visual read of `target.state.selection` and write through `target.dispatch`, the ephemeral-store blur proxy, and Visual-only lifecycle coupling. Prove that Visual mounts and operates with no CodeMirror view. CodeMirror still mounts for Source and ProseMirror still mounts for Visual.

For rollback, revert the last change and release the prior compatible build. Verify in the same browser profile with IndexedDB, its service worker and cached shell, and pending edits intact. The prior build must reopen the project and deliver pending edits once. Preserve recovery drafts and local work. If the final gate fails, retain the hidden view and keep independently verified extractions.

## Acceptance

Focused tests cover mode changes in both directions, the named selection regression, reverse selections, syntax boundaries, Unicode UTF-16 offsets, and unrepresentable visual ranges. They cover stale Insert dialogs after a rename, remote edits before and across a selection, and rejection without partial multi-file writes. Existing tests for Loro binding, review undo, visual edit planning, comments, and presence remain relevant. Browser scenarios exercise pointer selection, keyboard navigation, paste, snippets, IME composition, undo and redo across mode changes, review accept and reject, offline editing, reconnect, and switching files while another collaborator edits. The visible selection, command target, review anchor, and remote caret must refer to the same source range throughout. No accepted edit may depend on a mounted hidden CodeMirror view.

The Stage 6 gate drives a real Neovim buffer edit through the CLI editor bridge and establishes that the extracted core commits it. Compare the resulting source with the browser view of the same project. Exercise UTF-8 byte ranges over multibyte text, peer updates, stale or rejected edits with draft recovery, editable capability enforcement, undo and redo grouping, and the existing offline and reconnect behavior. Inspect the bridge write path to confirm that it submits through the shared transaction and history operations. A shared session import or a fixture pretending to be a Neovim buffer cannot satisfy this gate. The evidence remains required when Stage 8 retires the hidden writer.
