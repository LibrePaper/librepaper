# A headless workspace for the reader

This is a proposal for moving project behavior out of `Reader.svelte` while keeping the current page, server protocol, project data, and storage model. [The work order](work-order.md) is the sole authoritative implementation sequence. The neighboring chapters define contracts for [sessions](session.md), [editing](editing.md), [rendering](rendering.md), and [compatibility](compatibility.md). [Languages](languages.md) and [Git](git.md) are independent optional proposals. If a chapter disagrees with observed code, amend the proposal before code moves.

For the current code boundaries and readiness notes across Stages 3–6b, see [the extraction note](extraction.md).

## The problem and the intended gain

`web/src/components/Reader.svelte` is the page that opens a project and draws it. It also coordinates permission changes, collaboration, file selection, editor commands, preview builds, annotations, history, Git panels, exports, mobile layout, and several asynchronous lifetimes. Some of that work has already moved to `web/src/lib/reader/`. In particular, `opening.svelte.js` sequences the source session, `collaboration.js` owns the room and rejoin, `workspace.svelte.js` manages the directory, and `preview-render.js` carries the render sequence. The component still supplies a large web of callbacks and mutable facts to those modules. A change in one feature can require understanding timing and state owned elsewhere in the page.

The proposed workspace is a thin lifecycle composition for one project opening in the current page. It coordinates the existing opening, collaboration, session, directory, and disposal modules. Svelte rune state can stay with the reader and existing modules where it already works. Svelte components remain responsible for drawing, focus, gestures, dialogs, and browser layout. The intended gain is clear ownership of session lifetime and document safety while Source, Visual, and Neovim through the CLI editor bridge become independent clients of shared document behavior. Those benefits need evidence from each extraction.

The cost is real. An extra boundary can add forwarding layers and duplicate mutable state. Each extraction must remove the old owner after the new one is proven. The plan preserves the server API, CRDT format, local database keys, sync policy, and rendered output.

## Shape and ownership

```mermaid
flowchart TD
    Entry[reader entry] --> Shell[Reader shell and Svelte views]
    Shell --> Opening[Small lifecycle owner]
    Opening --> Existing[Existing opening and collaboration modules]
    Existing --> Session[Project session and Loro]
    Shell --> Source[CodeMirror Source surface]
    Shell --> Visual[ProseMirror Visual surface]
    Source --> Core[Shared LibrePaper editing core]
    Visual --> Core
    Neovim[Neovim] --> Bridge[CLI editor bridge]
    Bridge --> Core
    Core --> Session
    Shell --> Render[Render coordinator]
    Render --> Session
```

`openWorkspace` names the small composition point for one project opening. The current reader opens once per page load and reloads when identity or capability replacement requires it. The lifecycle owner reports opening status, document metadata, capabilities, source access, subscriptions, and disposal. It can delegate to the current `createOpening`, `createReaderCollaboration`, `createWorkspace`, and `project-session.js` modules. It does not require a universal snapshot, event bus, or ports framework. The CLI editor bridge keeps its own opening and disposal lifecycle.

Opening keeps the existing slug, account context, and access key behavior. `project-identity.js` and the current collaboration checks remain authoritative. The extraction must preserve the present rule that an explicit server refusal does not fall back to a cached copy. It must keep existing offline records discoverable under their current keys. Capabilities come from the document response and are enforced again by the server. Local command guards improve feedback. [Sessions](session.md) specifies identity, availability, and recovery in detail.

An illustrative composition API follows. Its shape follows the current modules and remains subject to the implementation PR.

```ts
type WorkspaceOpening = {
  readonly state: OpeningState
  readonly document: DocumentMetadata | null
  readonly session: DocumentSession | null
  subscribe(listener: () => void): () => void
  close(): Promise<void>
}

function openWorkspace(input: {
  slug: string
  key?: string
  arrivedFile?: string
  opening: ReturnType<typeof createOpening>
  directory: ReturnType<typeof createWorkspace>
}): WorkspaceOpening
```

The owner reports the state the reader needs for availability and shutdown. Existing rune state remains readable through the Svelte layer. Commands keep their current return values until a specific migration needs a typed result. `close()` is idempotent. It invalidates callbacks, stops new writes, and flushes or reports the latest local persistence target before retiring resources. Browser shutdown remains best effort. Deferred operations and failed replay bytes remain recoverable until an explicit recovery decision.

`DocumentSession` owns the live project tree, source identity, local durability status, presence, and collaboration lifecycle. It initially wraps the existing collaboration and project session code. Durable coverage keeps its existing meaning. Source, Visual, and Neovim are required first-class clients of the shared LibrePaper editing core. CodeMirror owns the Source surface, ProseMirror owns the Visual surface, and the CLI editor bridge adapts Neovim buffers. All three submit document edits through the core, which uses Loro's existing `UndoManager` for each live document. Selection, tracked changes, comment anchors, presence, and command semantics move in proven stages. The hidden CodeMirror view used by Visual remains until equivalence permits its removal. [Editing](editing.md) defines those stages.

Rendering first captures exact request inputs for preview, compile, Run, export, and agent operations. A small coordinator follows only after request identity and cancellation are proven. Cached pages, asset gathering, PDF diagnostics, SyncTeX, and local execution retain their current policies unless a dedicated change proves an adjustment. See [rendering](rendering.md). Language capabilities and Git presentation are independent optional work described in [languages](languages.md) and [Git](git.md).

## Dependency and state rules

The lifecycle owner may depend on the existing opening, collaboration, and session modules. Shared editing behavior depends on document operations and Loro semantics. The Source and Visual adapters and the CLI editor bridge depend on that behavior. Rendering takes explicit source and project inputs. The core editing modules should avoid imports from `components/`, CodeMirror, ProseMirror, translated messages, and DOM APIs. A focused import check can enforce this rule once code is extracted. The Svelte reader and existing modules can retain rune state where it serves them.

The reader supplies its current callbacks and reads existing reactive state while the lifecycle owner is extracted. It should avoid a competing copy of the project tree. UI preferences such as pane width, active dialog, scroll position, and mobile navigation remain in the shell or existing preference modules. User facing text stays in Paraglide catalogues and is chosen at the view boundary. Worker code remains free of message imports.

The dependency guard should target only the extracted shared core. It should reject imports of editor surfaces, Svelte, DOM code, and bridge transport or persistence code there. Add checks when there is code to protect and keep exceptions explicit. Review must also establish that moving a dependency leaves its behavior and disposal order intact.

Long running operations use the existing generation and cancellation mechanisms and recheck the active document after each await. Callbacks from a closed opening cannot publish new UI state. Local persistence already in flight may finish according to its current durability contract after UI delivery stops. The exact teardown order belongs beside each resource owner.

## Keep the reader page stable

The page must retain its current markup and observable interaction while code moves. `entries/reader.js` mounts the reader into `document.body` because CSS addresses direct body children. The same entry also handles preview windows, font and renderer data blocks, sign out, offline shell registration, and CRDT prefetch. A workspace migration does not move those entry responsibilities into a headless runtime. The reader's navigation, main landmark, panels, editor mount, preview frame, keyboard handling, modal placement, and mobile surfaces stay in Svelte.

The [Reader ownership audit](reader-ownership.md) maps the remaining responsibilities and their dependencies. Decompose `Reader.svelte` after ownership is stable. Extract view components when their inputs and outputs are explicit and the resulting DOM remains equivalent. The already extracted `components/reader/` views can continue to receive props. Keep IDs, focus targets, ARIA relationships, element order, classes that CSS or tests depend on, and frame messaging behavior. A visual extraction must document any intended DOM change and use the relevant browser test. Preserve the existing preview window branch. A detached preview can continue opening without a project session.

During transition, the thin lifecycle owner delegates to `createOpening`, `createReaderCollaboration`, `createWorkspace`, and the current project session. A later extraction removes the obsolete callback path once ownership moves. The [compatibility chapter](compatibility.md) defines observations and fixtures to retain.

## Proposed paths and TypeScript plan

Place a small lifecycle owner near `web/src/lib/reader/`, where the current opening modules live. Place shared editing behavior under `web/src/lib/` with a name that reflects document editing rather than the reader shell. Keep the existing modules in place until a responsibility moves. There is no planned `workspace/browser/` port tree. The proposal does not require a generic adapter solely to connect the reader to its current rune state.

Use TypeScript or JSDoc at the specific new boundary. Type the file identity, source revision, selection, edit intent, acknowledgment, and render request where they cross owners. Existing JavaScript modules can keep their current types until moved. Type checks belong to the relevant web PR. Broad conversion of unrelated utilities adds no value to this plan.

Desktop continues to use the browser reader in its web view and its existing local build and Git bridge. Neovim already reaches the shared project session through the CLI editor bridge. Stage 6 makes the bridge a real consumer of the same headless edit operations used by the browser, before Stage 7 starts moving Visual writes. The CLI keeps its command and sync protocol, and the packaged bridge runs without the browser lifecycle owner. VS Code is a possible future consumer. This proposal includes no VS Code plugin work. Agents continue through the existing MCP tool and token contract. Lazy loading remains important. `opening.svelte.js` delays the collaboration import for readers who need only a published projection. Preserve that loading boundary. Renderer engines and language tooling load when selected or needed.

## Work order and rollback

[The work order](work-order.md) is the sole authoritative sequence and set of phase gates. It starts by probing suspected safety defects and fixing confirmed failures, then establishes a reader-level executable baseline. Lifecycle composition, rendering request identity, selection, shared editing semantics with Neovim bridge parity, the Visual writer, and retirement of the hidden CodeMirror view follow in that order. [Stage 9](work-order.md#stage-9-improve-test-coverage-reliability-and-speed) improves test coverage, reliability and speed across the project. Language work and Git presentation can proceed independently. Each implementation PR identifies the behavior it changes, the owner that moved, the old path removed, the evidence collected, and the recovery path.

Resume testing with the [post-Stage 10 proposals](test-next.md).

Use one rollback rule throughout. Revert the last change and release the prior compatible build. Test the return in the same browser profile with its IndexedDB, service worker, cached offline shell, and pending work intact. The prior build must open and deliver pending edits once. Preserve recoverable local bytes and reconcile later confirmed server edits. A server backup is for a demonstrated server data incident, with document-scoped repair where possible.

Stop expanding a phase when its owner becomes a forwarding layer, duplicate mutable state grows, an invariant lacks behavioral evidence, or the change needs an unexplained storage or protocol migration. Retain useful completed extractions. The result is better ownership and safer document behavior, even if the hidden CodeMirror view remains.
