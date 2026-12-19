# A headless workspace for the reader

This is a proposal for moving project behavior out of `Reader.svelte` while keeping the current page, server protocol, project data, and storage model. It is a sequence of reviewable migrations. The neighboring chapters define the narrower contracts for [sessions](session.md), [editing](editing.md), [rendering](rendering.md), [languages](languages.md), [Git](git.md), and [compatibility](compatibility.md). If a chapter disagrees with observed code, the implementation is the baseline to preserve and the proposal should be amended before code moves.

## The problem and the intended gain

`web/src/components/Reader.svelte` is the page that opens a project and draws it. It also coordinates permission changes, collaboration, file selection, editor commands, preview builds, annotations, history, Git panels, exports, mobile layout, and several asynchronous lifetimes. Some of that work has already moved to `web/src/lib/reader/`. In particular, `opening.svelte.js` sequences the source session, `collaboration.js` owns the room and rejoin, `workspace.svelte.js` manages the directory, and `preview-render.js` carries the render sequence. The component still supplies a large web of callbacks and mutable facts to those modules. A change in one feature can require understanding timing and state owned elsewhere in the page.

The proposed workspace is a headless, per project runtime. It gives the page a coherent way to open, observe, command, and close a project. It owns domain state and effects that should also be usable by another client surface. Svelte components remain responsible for drawing, focus, gestures, dialogs, and browser layout. A smaller reader can subscribe to the workspace and adapt its commands to the existing controls. This should make ownership and teardown explicit, let tests exercise behavior without mounting the whole reader, and allow future surfaces to reuse project behavior. Those are expected benefits to measure during migration, not assumptions that justify a rewrite.

The cost is real. An extra boundary means explicit ports and types, more adapters during transition, and a risk of duplicating state while old and new paths coexist. Each migration must remove the old owner after the new one is proven. No new server API, CRDT format, local database schema, sync policy, or rendered output is implied.

## Shape and ownership

```mermaid
flowchart TD
    Entry[reader entry] --> Shell[Reader shell and Svelte views]
    Shell --> Adapter[Svelte workspace adapter]
    Adapter --> Runtime[openWorkspace runtime]
    Runtime --> Session[DocumentSession and project tree]
    Runtime --> Preview[PreviewController]
    Runtime --> Languages[Language services]
    Runtime --> Git[Git service]
    Session --> Ports[Runtime ports]
    Preview --> Ports
    Git --> Ports
    Ports --> Existing[Existing browser and server adapters]
    Shell --> Surfaces[EditorSurface and preview frame]
    Surfaces --> Adapter
```

`openWorkspace` is the composition root for one opened project. It creates only the services needed for that project and offers a snapshot, subscriptions, commands, and disposal. A browser adapter supplies fetch, room, persistence, asset, renderer, clock, and environment capabilities. The runtime must not import a Svelte component, manipulate the DOM, infer the active page from global `location`, or write a second project store. Browser adapters may still use the existing API modules and storage code. The runtime speaks through ports and existing domain shapes until migration evidence supports a narrower type.

The workspace identity includes the server origin, slug, access scope, and document identity once known. The access scope records the account or bearer link context under which the project was opened. A slug alone cannot establish that an offline copy or a reconnect refers to the same document under the same authority. `project-identity.js` and the current collaboration checks remain authoritative. The runtime must preserve the present rule that an explicit server refusal does not fall back to a cached copy. Capabilities come from the document response and are enforced again by the server. Local command guards improve feedback but never constitute authorization. [Sessions](session.md) specifies the identity and recovery rules in detail.

An illustrative public API follows. Names and exact type fields are subject to the first contract PR. The example describes ownership rather than claiming these types exist today.

```ts
type WorkspaceSnapshot = Readonly<{
  phase: "opening" | "ready" | "offline" | "failed" | "closed"
  document: DocumentMetadata | null
  capabilities: ProjectCapabilities
  session: SessionStatus
  files: readonly WorkspaceFile[]
  activeFileId: string | null
  preview: PreviewState
  git: GitState
}>

type WorkspacePorts = {
  documents: DocumentPort
  collaboration: CollaborationPort
  localProjects: LocalProjectPort
  assets: AssetPort
  rendering: RenderingPort
  git: GitPort
  clock: ClockPort
}

type Workspace = {
  getSnapshot(): WorkspaceSnapshot
  subscribe(listener: (snapshot: WorkspaceSnapshot) => void): () => void
  openFile(id: string): void
  edit: EditorController
  preview: PreviewController
  git: GitController
  close(): Promise<void>
}

async function openWorkspace(input: {
  server: string
  slug: string
  access: AccessScope
  key?: string
  arrivedFile?: string
  ports: WorkspacePorts
  signal?: AbortSignal
}): Promise<Workspace>
```

The snapshot is an immutable projection for clients. It does not expose a mutable Loro object, CodeMirror view, `Window`, or Svelte proxy. A service can expose a focused subscription for high frequency changes such as caret presence or render progress. Commands return results or typed errors where the caller must choose a UI response. A command that is unavailable because of role or lifecycle has a defined result. The workspace may keep internal mutable state, but only one service owns each piece. `close()` is idempotent and invalidates delivery before releasing owned subscriptions and resources.

`DocumentSession` owns the live project tree, source identity, local durability status, presence, and collaboration lifecycle. It wraps the existing collaboration and project session code at first. It does not invent a second CRDT or equate an empty send queue with durable work. `EditorController` owns document selection, source edits, editor commands, and state that must survive a view remount. `EditorSurface` owns the mounted CodeMirror or ProseMirror view and its DOM subscriptions. Their contract and the distinction between controller and mounted surface are in [editing](editing.md).

`PreviewController` owns requests, cancellation, result identity, status, and publication decisions. A `RenderRequest` captures the source and navigation facts needed to reject stale work. Renderers and the preview frame remain adapters. Cached pages, asset gathering, PDF diagnostics, SyncTeX, and local execution keep their current policies unless a dedicated change proves a policy adjustment. See [rendering](rendering.md). Language services identify file formats and offer syntax, checks, outline, and conversion capabilities without making the workspace import every engine at open time. See [languages](languages.md). The Git service exposes web history and desktop operations through the appropriate adapter and does not pretend that a web project runs Git locally. See [Git](git.md).

## Dependency and state rules

The dependency direction is from UI to workspace contracts to domain services to ports. Platform adapters implement ports and can import existing browser modules. Domain services cannot import `components/`, Svelte runes, translated messages, `window`, or `document`. A service may depend on another service only through its published contract. Cross service flows belong in `openWorkspace` or a small coordinator with named inputs and disposal. Rendering receives a source snapshot from `DocumentSession`, for example, and returns a result for publication. It should not reach into a component to read a mix of current facts after an await.

The Svelte adapter turns workspace notifications into reactive values. It owns no competing copy of the project tree and does not decide whether a render result is current. UI preferences such as pane width, active dialog, scroll position, and mobile navigation remain in the shell or existing preference modules. A preference that affects a domain command is passed as an explicit option. User facing text stays in Paraglide catalogues and is chosen at the view boundary. Domain errors carry codes and structured detail rather than translated sentences. Worker code likewise remains free of message imports.

Dependency rules need an executable guard once the first headless files exist. A focused import rule can reject `components/`, `.svelte` files, Svelte runtime imports, and direct browser globals beneath `lib/workspace/`, with an allowlist for `lib/workspace/browser/`. A second rule can keep browser adapters out of core service imports. Run those rules with the affected web checks. The first rule should start with narrow path coverage and an explicit list of exceptions, then remove exceptions as delegates move. Code review still checks indirect dependencies and whether a port models a real capability.

No general event bus is proposed. A broad bus would hide ownership and ordering. A snapshot plus focused subscriptions is enough until a concrete use case proves otherwise. Long running operations receive a cancellation signal or generation token and recheck the active document after each await. Callbacks from a closed workspace must not publish new UI state. Local persistence already in flight may finish according to its current durability contract even after UI delivery stops. The exact ordering of teardown should be specified beside the service that owns each resource.

## Keep the reader page stable

The page must retain its current markup and observable interaction while code moves. `entries/reader.js` mounts the reader into `document.body` because CSS addresses direct body children. The same entry also handles preview windows, font and renderer data blocks, sign out, offline shell registration, and CRDT prefetch. A workspace migration does not move those entry responsibilities into a headless runtime. The reader's navigation, main landmark, panels, editor mount, preview frame, keyboard handling, modal placement, and mobile surfaces stay in Svelte.

Decompose `Reader.svelte` by ownership rather than by arbitrary visual size. First let the component call a single adapter for project state and commands. Extract view components only when their inputs and outputs are explicit and the resulting DOM remains equivalent. The already extracted `components/reader/` views can continue to receive props during this transition. Keep IDs, focus targets, ARIA relationships, element order, classes that CSS or tests depend on, and frame messaging behavior. A visual extraction must document any intended DOM change and use the relevant browser test. Preserve the existing preview window branch and do not require a workspace simply to display a detached preview.

Avoid a flag day conversion of `Reader.svelte` or a broad rename of `lib/reader`. During transition, the compatibility adapter may delegate to `createOpening`, `createReaderCollaboration`, `createWorkspace`, and the current render coordinator. It should expose the new contract without reimplementing their internals. Each later PR replaces one delegate, removes its obsolete callback path, and confirms one owner remains. The [compatibility chapter](compatibility.md) defines the observations and fixtures to retain across each replacement.

## Proposed paths and TypeScript plan

Place contracts under `web/src/lib/workspace/` with a small `index.ts`, `types.ts`, and service files named for their owner. Place browser implementations under `web/src/lib/workspace/browser/`. Keep Svelte binding code in `web/src/lib/reader/workspace-adapter.svelte.ts` or a nearby UI specific path. The existing `web/src/lib/reader/` modules stay where they are until their owner migrates. Do not add aliases or barrel imports that make the dependency direction harder to inspect.

New public contracts and new headless modules use TypeScript. Current JavaScript modules can be adapted with JSDoc or small typed wrappers as they move. Type the boundary at each migration rather than converting unrelated utility files. Use discriminated results for opening, saving, and rendering outcomes where they replace ambiguous booleans. Avoid `any` at the public API. Existing `any` inside a transitional adapter can be localized and removed with its delegate. Type checks are part of the relevant web PR, not a reason to rewrite all of `web/src`.

The runtime is browser capable and uses browser ports in the current app and controlled ports in focused tests. External clients need the same project semantics through an appropriate boundary, without a shared JavaScript runtime requirement. Desktop can use the browser workspace inside its current web view and provide local build and Git ports through its existing bridge. Neovim and VS Code can use protocol clients or thin native adapters for documents, edits, presence, and diagnostics while retaining their own editor surfaces. The CLI can keep its command and sync protocol and adopt the documented identity, capability, and error contract where those operations overlap. Agents can use the existing MCP tool and token contract, with the server enforcing permissions and recording edits. A proposal to make these clients embed this runtime would need a separate use case and design. Lazy loading remains important. `opening.svelte.js` currently delays the collaboration import for readers who need only a published projection. The new composition root must preserve that loading boundary. Renderer engines and language tooling should load when selected or needed, as they do today, instead of entering the initial bundle through a type level convenience import.

## Migration sequence and rollback gates

Each milestone produces a separate reviewable PR or a small set of tightly related PRs. The gate is evidence that the old page behavior still works, plus a clear way to revert the slice. Tests and checks follow `AGENTS.md` and target changed files. Browser behavior changes need their relevant browser tests. A milestone does not advance on an unresolved regression in offline recovery, edit durability, role changes, preview freshness, or document identity.

0. **Baseline and compatibility.** Record the current opening paths, roles, online and offline transitions, preview behavior, DOM anchors, and targeted tests in [compatibility](compatibility.md). Add no new runtime. The rollback gate is a baseline that can be compared without changing behavior.
1. **Contracts and boundaries.** Introduce `Workspace`, snapshot, command results, and ports. Add the browser composition adapter around current modules. Keep the existing `Reader.svelte` path available for immediate revert. The gate is type coverage at the boundary and identical opening outcomes for the documented paths.
2. **Legacy ownership retirement.** Move one state owner at a time from reader variables and callbacks into the adapter, then into the runtime. Delete each duplicate field and callback after the replacement is connected. Check reachability of the test only `paperVisual` path from current production entry points before retiring it. Keep shared language engines and the live ProseMirror path. The gate is a traceable single owner for each moved state, a documented reachability finding for `paperVisual`, and no growth in parallel state.
3. **Document and session.** Put metadata, identity, joining, presence, local durability, and lifecycle behind `DocumentSession`. Retain `createReaderBoot`, `createOpening`, `createReaderCollaboration`, and `project-session.js` as delegates until behavior matches. The gate covers reconnect, stale replies, role change, offline copy, and close while local work persists.
4. **Editor.** Introduce `EditorController` and a mounted `EditorSurface` bridge. Move source commands and per file editor state deliberately. The gate covers selection, undo, caret presence, visual editor switching, remount, and read only transitions without losing edits.
5. **Rendering.** Introduce `PreviewController` and `RenderRequest` around the current coordinator and renderer. Migrate request creation, stale result rejection, status, and publication separately. The gate covers rapid edits, file switches, cached output, PDF and HTML publication, and a detached preview window.
6. **Languages.** Give format recognition and language features explicit providers. Move one format at a time with lazy imports and existing engine behavior. The gate covers representative source and preview paths for every supported format before retiring a shared branch.
7. **Reader composition.** Bind the shell to the workspace snapshot and commands. Move only view specific state into smaller Svelte components, preserving the DOM contract. The gate is relevant browser coverage for desktop, mobile, keyboard, panels, and focus.
8. **Git.** Route web history and desktop Git through the Git contract, keeping their distinct capabilities and existing sign in and conflict flows. The gate is the existing Git scenarios plus clear unavailable states for clients without a Git operation.
9. **Cleanup.** Remove compatibility delegates, redundant Svelte state, obsolete imports, and transitional types once their last caller is gone. Document final owners and update development guidance. The gate is no adapter that merely forwards an obsolete contract and no unreviewed storage or wire change.

Rollback means reverting the latest slice to the last known working owner, not maintaining two permanent implementations behind a flag. Where a slice touches persistent data or the wire contract, stop and design compatibility separately before merging. The intended migration does not require such a change. Existing deployment and server versions must keep opening the same projects.

## First PRs and stopping rule

After the specification, the first implementation PR should build an executable baseline oracle from the observed opening and editing behavior in [compatibility](compatibility.md). It should exercise concrete routes and session states against the current reader before introducing an adapter. The second should add the typed contract and browser adapter around the current opening path, without moving editor or rendering logic. The third should move one narrow owner, likely document metadata and lifecycle, and remove its duplicate reader state. These establish whether the boundary reduces coupling in practice. Each PR should state which state moved, which old path disappeared, which targeted checks ran, and which observable behavior was preserved.

Stop the migration if the adapter becomes a second reader controller with more callbacks than the current composition, if a service needs to read Svelte or DOM state to work, if type conversion expands into unrelated code, or if a slice changes user behavior merely to simplify the design. Revisit the contracts with evidence from that slice. A smaller result can retain some existing `lib/reader` modules if it yields clear ownership and reliable teardown. The objective is a maintainable project runtime that the existing reader can use safely.
