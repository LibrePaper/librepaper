# Editing in a shared document session

This chapter specifies how the workspace edits one project file through source and visual surfaces. It belongs beside [the workspace overview](README.md), [sessions](session.md), [rendering](rendering.md), [languages](languages.md), [compatibility](compatibility.md), and [Git](git.md). Those chapters own layout, session lifecycle, output, language support, compatibility policy, and repository workflow. This chapter owns document state, selection, edit authority, and the transition away from a hidden source editor. It proposes an internal web architecture. It changes no wire protocol, persisted project format, Loro container layout, or server contract.

## Current path and the fault line

`web/src/components/Editor.svelte` owns a CodeMirror `EditorView`, caches an `EditorState` per file and Loro document, and uses the pinned `loro-codemirror` binding described in `docs/dev/loro-codemirror.md`. The binding projects Loro text into CodeMirror, writes user transactions back, and restores selection during undo. `web/src/lib/loro-review-undo.js` adds review anchors to that history. The editor also handles tracked changes, comments, presence, diagnostics, bibliography, insert dialogs, and file changes. `web/src/lib/visual-markup/view/visual-editor.ts` contains a CodeMirror visual layer, but `Editor.svelte` uses the ProseMirror pane for its current visual editing path.

`web/src/components/ProseMirrorPane.svelte` supplies the current visual editor through `web/src/lib/prosemirror-v2/`. It receives the CodeMirror view as `target`. It reads `target.state.doc`, dispatches planned source changes through `target.dispatch`, and mirrors source updates back into its own document. CodeMirror stays mounted behind the pane, including while ProseMirror owns the caret. `Editor.svelte` proxies the source ephemeral store so the hidden CodeMirror blur cannot delete presence while the visual pane is focused. Keep that guard until the visual pane no longer depends on the hidden view. This arrangement makes an editor view carry document authority that belongs to neither visible surface.

One active selection is required. Consider `Alpha **bold** target omega.`. The user selects source offsets 0 through 5, then changes to Visual and selects `target`, which maps to source offsets 15 through 21. Inserting `INSERT` must produce `Alpha **bold** INSERT omega.`. If Insert still reads the parked CodeMirror selection, it replaces `Alpha`. The same stale selection can attach a comment to the wrong text or place a generated snippet in the wrong paragraph. A visible surface must publish its selection to shared state before any toolbar, menu, dialog, or keyboard command captures a target. The parked surface may remember a private viewport and caret for returning to it, but its caret has no command authority.

## Ownership

Introduce a headless `DocumentSession` for one open project session and a selected file identity. It wraps the existing session and Loro document. It owns file lookup by Loro container ID, source snapshots, Loro subscriptions, edit transaction submission, undo manager lifetime, review metadata, remote presence, and per-file state. It does not render DOM or import CodeMirror or ProseMirror. A file path is a display and lookup value. The Loro text container ID, scoped to its owning Loro document, remains the write identity even across a rename.

`EditorController` is the single command and focus coordinator for an active `DocumentSession`. It owns the active file, active surface ID, one authoritative source selection, mode changes, `editAvailability`, captured Insert targets, and dispatch of edit plans. It refuses commands from a detached surface or a file that is no longer active. It publishes source selection to review, presence, and UI consumers. It asks the surface to focus and reveal after an accepted edit, rather than moving a hidden view. `editAvailability` reports whether the active range can be mapped and edited, with a reason when it cannot. Toolbars and menus consume that answer before enabling an action.

Each `EditorSurface` adapts one visible editing implementation. A source adapter wraps CodeMirror. A visual adapter wraps ProseMirror. The existing CodeMirror visual decorations remain part of the source adapter until their supported behavior has moved. Surfaces render a session snapshot, report source-addressed selections and user edit intents, and apply controller acknowledgments. A surface can be mounted or parked without changing document ownership. A parked surface cannot submit an edit or selection. This contract lets source mode keep its familiar editing behavior while removing CodeMirror as the visual pane's data bus.

The types below describe ownership and validation, not required names or a new public API. The token is local to the browser session. Raw Loro handles stay behind `DocumentSession`.

```ts
type FileRef = {
  sessionToken: object;
  fileId: string;
  path: string;
  containerId?: string;
};
type SourceRange = { anchor: number; head: number; assoc?: -1 | 1 };
type Selection = {
  file: FileRef;
  primary: SourceRange;
  ranges: readonly SourceRange[];
  revision: number;
  surfaceId: string;
};
type SourceEdit = { from: number; to: number; insert: string; expected?: string };
type EditIntent = {
  files: readonly {
    file: FileRef;
    baseRevision: number;
    edits: readonly SourceEdit[];
  }[];
  selectionAfter?: SourceRange;
  origin: 'typing' | 'paste' | 'format' | 'insert' | 'review';
};
interface EditorSurface {
  id: string;
  attach(controller: EditorController, file: FileRef): void;
  render(snapshot: { source: string; revision: number }): void;
  readSelection(): readonly SourceRange[];
  setSelection(ranges: readonly SourceRange[]): void;
  reveal(range: SourceRange): void;
  focus(): void;
  detach(): void;
}
interface EditorController {
  activate(surfaceId: string, file: FileRef): void;
  publishSelection(surfaceId: string, ranges: readonly SourceRange[]): void;
  editAvailability(command: string): { allowed: boolean; reason?: string };
  captureInsertTarget(): AnchoredTarget | null;
  submit(surfaceId: string, intent: EditIntent): EditResult;
}
interface DocumentSession {
  snapshot(file: FileRef): { source: string; revision: number };
  transact(intent: EditIntent): EditResult;
  capture(file: FileRef, ranges: readonly SourceRange[]): AnchoredTarget;
  undo(): EditResult;
  redo(): EditResult;
}
```

The controller accepts a selection event only from its active surface and current file. It stores a Loro cursor for each endpoint where a target must survive asynchronous work or remote edits. Ordinary immediate commands can use source offsets tied to a snapshot revision. CodeMirror may have multiple ranges, so the source adapter publishes all of them with one primary range. Commands that support multiple ranges retain them. A visual adapter that supports only one range must explicitly collapse on activation or report unavailable for a command that needs all ranges. It must not leave hidden secondary ranges able to edit. When a mode changes, the outgoing surface publishes its final selection, the controller maps that source range into the incoming surface, and only then does the incoming surface become command active. If mapping cannot represent the range, the incoming surface reveals the corresponding source block or reports that the action is unavailable. It never silently falls back to an earlier caret.

## Source coordinates and visual mapping

The session and controller speak source UTF-16 offsets, matching the existing CodeMirror and Loro cursor path. A source selection includes direction through `anchor` and `head` and, where a collapsed caret touches markup, association. The visual surface owns a mapping between ProseMirror positions and source offsets for its current parse. That map carries its source revision. `web/src/lib/prosemirror-v2/review-map.js` already demonstrates source to visual fitting for review decorations. Selection and edit mapping need explicit round trips, including marks, hidden syntax, opaque objects, and boundary affinity. A displayed character range may cross several source spans. A visual command must return either a complete source range or a guarded edit plan. It cannot guess by subtracting rendered lengths.

On each visual selection event, convert ProseMirror anchor and head to source endpoints using the current parse and record the result in the controller. On a source to visual transition, map the controller range into ProseMirror positions with the requested edge association. On a visual to source transition, use the controller's latest source range. For a selection inside `**bold**`, the source range may include only the letters while formatting commands deliberately expand to delimiters. That expansion belongs to the format planner, not the selection mapper. For a hidden comment marker or an opaque table, the mapper may return an unrepresentable result. The controller can offer source editing at that range and leave the document untouched.

The visual parser's snapshot and mapping must be updated together. A selection event from a previous parse revision is discarded and the surface is asked to remap against the current source. Source edits received from another collaborator transform the active selection through Loro cursors, then refresh the visible surface. CodeMirror and ProseMirror can keep their own ephemeral DOM selection while rendering. Only the controller selection is read by toolbar commands, Insert, comment creation, and presence publication. `web/src/lib/visual-presence.js` remains the presence serializer. Its producer changes from the pane or hidden editor to the controller's active selection.

## Edit transactions

All user edits submit a plan through `DocumentSession.transact`. The plan carries a file identity, base revision, ordered nonoverlapping source changes, expected text for replacements when appropriate, origin, and an optional resulting selection. The session validates every range against the current text before writing anything. It checks that the owning Loro document and text container still match, that replacement expectations hold, and that the current revision can be mapped safely. A remote edit outside the target can be rebased through Loro cursors or a validated change map. A remote edit overlapping the target rejects the whole plan. A stale path that now names another container also rejects it. A visual parser that cannot account for a source change rejects its plan before mutation and retains its draft for recovery.

The session records a coherent logical user action with the existing Loro origin and undo semantics. That grouping does not claim atomic persistence across files or a new storage transaction. It preserves review records, tracked change planning, anchor mapping, and the exclusions already used for directory, anchor, line ending, and prune origins in `Editor.svelte`. It preserves the review undo facade in `loro-review-undo.js` while moving its lifecycle out of `EditorState`. A multi-file Insert plan validates all file identities and edits before the first write. Its visible file and auxiliary file changes belong to the same logical undo action. The controller applies the returned selection after the accepted commit and tells the active surface to reveal it. A rejected plan has no write and does not move selection.

Source typing can initially pass through a CodeMirror adapter that translates a CodeMirror transaction into the shared plan. Remote and session commits flow back as render updates marked as external, so the adapter does not submit them again. Visual editing continues to use the existing planners in `web/src/lib/prosemirror-v2/`, including `replace-range.js`, mark handling, and review checks. The visual adapter sends their source edits to the session directly. The controller owns the guard against a second submission from a host echo. `Editor.svelte` becomes composition and UI wiring rather than the place where an invisible view is used as the write gateway.

Undo and redo are commands on the session. They apply through the existing Loro manager, restore a source selection for the active user, and publish a single resulting snapshot. The visual surface maps that selection back into its document. Mode changes place the same undo boundary currently used in `Editor.svelte`, so an edit before a switch does not accidentally merge with one after it. Review accept and reject remain document operations with their existing origins and anchor effects. No surface keeps an independent authoritative history.

The source adapter retains CodeMirror's current IME transaction and binding semantics while it is the active source surface. The visual adapter owns provisional composition text privately until its planner can submit a complete source edit. While composing visually, remote snapshots can be buffered or mapped only where the current visual implementation can prove safety. If a concurrent edit crosses the composition range, preserve the draft and offer the current recovery path from `ProseMirrorPane.svelte`. A mode or file switch first finishes or cancels the composition according to the active surface's established behavior, then transfers selection. The visual adapter does not publish half-composed text to Loro. Offline operation still writes to the same local Loro document and existing persistence path in `web/src/lib/offline-persistence.js`. Reconnection imports remote changes through the session subscription, with the same validation and selection transformation as any other remote batch.

## Migration and exit

First extract the source addressed selection and edit target code from `Editor.svelte` into a controller facade while CodeMirror remains the sole writer. Route Insert, formatting, comments, and toolbar state through the controller. Add a regression test for the `Alpha **bold** target omega.` sequence and verify Insert replaces `target`, never `Alpha`. Keep the existing source behavior and undo binding in this phase.

Next move visual selection publication and source mapping into the visual adapter. Make mode switches transfer the active selection explicitly. Port the pane's planned writes from `target.dispatch` to `DocumentSession.transact`, while its source subscription reads session snapshots. Move undo, review, presence, and recovery ownership one path at a time. At each cutover, compare resulting source, Loro identities, review anchors, undo grouping, local presence, and restored selection against the current path. Keep a development switch that routes the visual pane through the previous CodeMirror gateway for diagnosis and rollback during migration.

The hidden CodeMirror exit is complete when `ProseMirrorPane.svelte` no longer receives a CodeMirror `target`, no visual command reads `target.state.selection`, no visual edit calls `target.dispatch`, and visual mode can mount without a CodeMirror view. Source mode still mounts CodeMirror when selected. Remove the gateway switch, hidden view, and the `Editor.svelte` ephemeral store blur proxy only after the acceptance cases pass. If a phase regresses editing, return that phase to the old gateway through the switch and retain the rejected plan or draft. Rollback does not convert documents or change server data.

## Acceptance

Focused tests cover mode changes in both directions, the named selection regression, reverse selections, syntax boundaries, Unicode UTF-16 offsets, and unrepresentable visual ranges. They cover stale Insert dialogs after a rename, remote edits before and across a selection, and rejection without partial multi-file writes. Existing tests for Loro binding, review undo, visual edit planning, comments, and presence remain relevant. Browser scenarios exercise pointer selection, keyboard navigation, paste, snippets, IME composition, undo and redo across mode changes, review accept and reject, offline editing, reconnect, and switching files while another collaborator edits. The visible selection, command target, review anchor, and remote caret must refer to the same source range throughout. No accepted edit may depend on a mounted hidden CodeMirror view.
