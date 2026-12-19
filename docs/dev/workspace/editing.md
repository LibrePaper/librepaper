# Editing in a shared document session

Source uses CodeMirror, Visual uses ProseMirror, and Neovim connects over the CLI editor bridge. Each edits the authoritative Loro document for its project session. The existing Loro `UndoManager` remains the history engine. The [workspace work order](work-order.md) tracks implementation and release evidence. [Sessions](session.md) covers persistence and transport.

## Ownership

- **Document session.** `web/src/lib/document-session.js` owns a Loro document's edit history, text lookup, document observer and per-container revision counters. It supplies guarded snapshots and transaction methods through `forTarget()`. A resolver supplies the current file location and may supply its revision, container ID and expected source. When the resolver omits the revision, snapshots use the revision of the observed text container. The session also applies Source binding batches and offscreen writes.
- **Browser controller.** `web/src/lib/editor-controller.js` owns the active file and text container, the active editing surface and its mount identity, the revision used to validate Visual selections, and the lifetime of captured Insert targets. It derives common Edit menu availability from the active surface's capabilities. It samples live source-addressed ranges from that surface and rejects stale or detached selections.
- **Browser adapters.** `Editor.svelte` composes the two surfaces, selects the usable mode from the user's preference, and handles focus, selection handoff, format-specific commands, review and presence. The Source binding retains CodeMirror's transaction ordering and IME behavior. The Visual pane gets snapshots and submits plans through a target bound to its owning session, file and text container. CodeMirror's view unmounts when Visual becomes active. Per-file CodeMirror state can still preserve a viewport and selection for a return to Source.
- **Neovim bridge.** `web/editors/edits.mjs` owns RPC revisions, byte ranges, transport acknowledgments and the disk mirror. It supplies its revision and live binding to the same snapshot and transaction core. See [the bridge adapter](#neovim-bridge-adapter).

File paths resolve names for display and commands. Writes identify the text by file ID and Loro container ID within the owning document. Reusing a path or replacing the text container invalidates old targets.

The editing core runs in the browser and the packaged CLI bridge. It uses Loro and reviewed headless document modules. DOM APIs, Svelte, CodeMirror, ProseMirror, UI messages, browser persistence, transport, and filesystem access belong to the clients and adapters. The [editing import guard](../../../web/tests/unit/editing-imports.mjs) follows transitive imports from the document session, controller, selection, history, and transaction modules. Review any new shared dependency before adding it to the guard.

[Work-order Stages 5–8](work-order.md#stage-5-make-selection-authoritative-across-both-editors) define the selection, shared core, Visual writer, and hidden-view retirement goals and their release evidence. The hidden CodeMirror view has already been removed from Visual. Source still handles active-file transactions and snippet expansion through its CodeMirror binding. Browser adapters still coordinate surface focus, mode handoff, format-specific commands, and presence. Parity compares shared document effects for equivalent supported operations, including committed source, review records, anchors, history and durable replay. Native input, selection presentation, snippet sessions and transport reconciliation have their own client-level checks.

## Source coordinates and visual mapping

Source offsets use UTF-16. A selection's `anchor` and `head` preserve direction. Source can publish several ranges and a primary range. Visual maps its single selection to source offsets using its current parse. It needs both a current mount and a current projection revision to publish that range. Visual presence validates file, container, pane, revision and bounds before publishing through `web/src/lib/visual-presence.js`. A blur clears presence for the current pane.

On a mode switch, the browser adapter transfers the selection it can map between surfaces. Commands sample only the active surface. For example, after selecting `Alpha` in Source and then `target` in Visual in `Alpha **bold** target omega.`, Insert replaces `target`. Unmapped Visual selections leave range-dependent menu commands unavailable. Format-aware edit planners can expand mapped ranges to include syntax delimiters where the command requires it.

## Edit transactions

Visual edits and Neovim edits submit guarded plans through the document session. Each plan identifies a file and text container, a base revision, the exact base source, structured changes with expected deleted slices, and the planned result. The writer checks the active binding and rejects stale or malformed plans before writing. A batch validates all its plans before the first write. An acknowledgment checks the resulting source against the plan. A mismatch after a commit requires reconciliation with the live document. The Visual pane keeps a rejected draft for recovery.

Source typing uses the pinned [Loro binding](../loro-codemirror.md). Its adapter passes ordered local splice batches to `writeSourceUpdate()` and handles external changes without sending them back as local edits. Source wire-up still uses CodeMirror's native transactions for its active file. Source Insert sends that file's edits through the view, including native snippet expansion. It sends auxiliary file edits through the session's guarded offscreen writer. Those paths use the same history but can make separate commits. Visual Insert submits a guarded multi-file batch through the session. A shared undo action groups document changes and does not provide atomic persistence across files.

The session owns the Loro observer and undo coordination. Its owning editor or bridge releases those resources when it retires the binding. Surface unmounts release view-owned callbacks and presence while history can carry across a Source and Visual mode change. The project opening owns durability and transport.

Both Insert paths capture file and container identities for additional edits. Source resolves the main range using Loro cursors and checks the selected text. It can rebase an additional edit strictly within the unchanged prefix or suffix of the same file. An edit touching or crossing the changed span is refused. Visual also requires the captured revision and exact source to match for each affected file. Targets expire when their file binding or surface changes, or when their dialog releases them.

Review records, tracked-change splices, and comment anchors retain their existing origin and undo rules. Offscreen writes commit text and review records together and follow comment anchors under their excluded origin. Undo and redo use the document's shared manager and its cursor metadata, including on mode changes. Review acceptance and rejection continue through their document operations.

Visual IME composition stays in the pane until it can submit a complete plan. The composition adapter can remap against current source where its mapping permits. The same base-source and revision checks apply to that plan. Draft recovery remains available when a concurrent change makes composition unsafe. Offline edits use the same local Loro document and [session persistence](session.md).

## Neovim bridge adapter

Neovim owns its buffers, focus and cursor behavior. The bridge checks the write capability, resolves the requested file revision, transforms a stale byte range when possible, and converts UTF-8 bytes to UTF-16 offsets. It then submits a plan against the current snapshot through `transactRpc()`. A stale request that cannot be safely redirected is rejected so the caller can preserve the draft. Revision and byte units at the RPC boundary stay the same. RPC edit grouping and undo and redo use the document's history with the bridge's existing boundaries.

## Acceptance

Exercise selection handoff in both directions and Insert after switching surfaces. Include reverse selections, multi-range Source selections, UTF-16 text, syntax boundaries, and unmapped Visual ranges. Cover stale Insert targets after renames, file or container replacement, and remote changes before and across a selection. Verify that rejected plans leave the document and selection alone. A browser scenario should cover editing, snippets, IME, review, presence, undo and redo, and offline reconnect while switching modes and files. No accepted Visual edit may depend on a mounted CodeMirror view.

Exercise the real Neovim client through the CLI editor bridge. Compare its resulting source with the browser view, including multibyte text, peer changes, stale edits, permissions, undo and redo grouping, and reconnect. The [workspace work order](work-order.md) records the required release gates.
