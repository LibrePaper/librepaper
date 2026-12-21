# A headless workspace for the reader

Reader composes project services and owns the browser page. Source, Visual, and Neovim through the CLI bridge share document behavior over Loro. The project format and room protocol remain compatible. Server replay now batches long update tails, and the browser stores pending suggestions separately from unrestricted edits. See [offline recovery and rollback](stage-23.md#offline-recovery-and-rollback) before switching clients.

- Current contracts are in [sessions](session.md), [editing](editing.md), [rendering](rendering.md), and [Reader ownership](reader-ownership.md).
- See [Stage 60](stage-60.md) for current workspace qualification and [Stages 41–46](stage-46.md) for the previous follow-up and its release limits. Release requirements are in [compatibility](compatibility.md). The [work order](work-order.md) records the original stage plan and release gates. Implementation plans superseded by the current contracts are historical. Earlier stage records preserve evidence for their stated revisions.
- Use the [test tier guide](test-tiers.md) to select checks, prepare prerequisites and replay browser failures.
- Earlier results are in the [extraction notes](extraction.md). [Languages](languages.md) and [Git](git.md) cover independent work.

## Shape and ownership

```mermaid
flowchart TD
    Entry[reader entry] --> Shell[Reader shell and Svelte views]
    Shell --> Opening[Opening and collaboration]
    Opening --> Session[Project session and Loro]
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

For one page opening, Reader composes `createOpening`, `createReaderCollaboration`, `createWorkspace`, and the project session directly. `createOpening` provides opening state, document metadata, capabilities, source access, session subscriptions, and controlled close. The bridge opens and disposes its own project session. [Sessions](session.md) covers identity, explicit server refusal, cached records, and recovery.

Controlled close blocks new writes and invalidates callbacks before awaiting local persistence. Reader uses the reported coverage to decide whether reload can proceed. The opening retains access to durability receipts when additional coverage is needed. A failed close offers a retry when recovery still depends on local persistence. Confirmed server durability can cover closed-session work when local caching fails and the cache has no unresolved recovery material. Browser shutdown remains best effort. Deferred operations and failed replay bytes remain recoverable until an explicit recovery decision.

The project session still owns the live project tree, durability, presence, and collaboration. The shipped `DocumentSession` owns editing snapshots, writes, revisions, and history for the live Loro document. Source keeps its CodeMirror binding. Visual and Neovim submit guarded plans through the session. Visual runs with the CodeMirror view unmounted. The browser controller validates selection against the binding supplied by Editor. Editor and its surfaces coordinate actual mounts, focus, mode handoff, format-specific commands, and presence. [Editing](editing.md) describes the shipped behavior and the ownership and evidence goals in [work-order Stages 5–8](work-order.md#stage-5-make-selection-authoritative-across-both-editors).

Preview input capture and scheduling live in the reader render modules. Compile Now, export, Run, and agent operations retain their own captured inputs and publication rules. [Rendering](rendering.md) describes those paths and the remaining evidence.

## Dependency and state rules

The Source and Visual adapters and the CLI editor bridge depend on the shared editing core. That core depends on Loro and reviewed headless document modules. Svelte, editor frameworks, DOM APIs, UI messages, transport, filesystem access, and persistence stay at the adapter boundary. The [editing import guard](../../../web/tests/unit/editing-imports.mjs) checks transitive imports. Rendering takes explicit source and project inputs. The Svelte reader and existing modules can retain rune state where it serves them.

Reader reads existing reactive state and uses the project session as the authority for the live tree. UI preferences such as pane width, active dialog, scroll position, and mobile navigation remain in the shell or existing preference modules. User facing text stays in Paraglide catalogues and is chosen at the view boundary. Worker code remains free of message imports.

Long running operations use the existing generation and cancellation mechanisms and recheck the active document after each await. Callbacks from a closed opening cannot publish new UI state. Local persistence already in flight may finish according to its current durability contract after UI delivery stops. The exact teardown order belongs beside each resource owner.

## Keep the reader page stable

The page must retain its current markup and observable interaction while code moves. `entries/reader.js` mounts the reader into `document.body` because CSS addresses direct body children. The same entry also handles preview windows, font and renderer data blocks, sign out, offline shell registration, and CRDT prefetch. A workspace migration does not move those entry responsibilities into a headless runtime. The reader's navigation, main landmark, panels, editor mount, preview frame, keyboard handling, modal placement, and mobile surfaces stay in Svelte.

The [Reader ownership audit](reader-ownership.md) maps the remaining responsibilities and their dependencies. Decompose `Reader.svelte` after ownership is stable. Extract view components when their inputs and outputs are explicit and the resulting DOM remains equivalent. The already extracted `components/reader/` views can continue to receive props. Keep IDs, focus targets, ARIA relationships, element order, classes that CSS or tests depend on, and frame messaging behavior. A visual extraction must document any intended DOM change and use the relevant browser test. Preserve the existing preview window branch. A detached preview can continue opening without a project session.

The [compatibility chapter](compatibility.md) defines observations and fixtures to retain.

Use TypeScript or JSDoc at boundaries where file identity, source revision, selection, edit plans and acknowledgments, or render inputs cross owners. Keep existing module types until a change needs them.

Desktop continues to use the browser reader in its web view and its existing local build and Git bridge. Neovim uses the shared session and edit operations through the CLI editor bridge. The packaged bridge keeps its command and sync protocol and has its own lifecycle. VS Code is a possible future consumer. Agents continue through the existing MCP tool and token contract. Lazy loading remains important. `opening.svelte.js` delays the collaboration import for readers who need only a published projection. Preserve that loading boundary. Renderer engines and language tooling load when selected or needed.

## Implementation status and review sequence

Stages 0–9 established the safety probes and reader baseline, then moved lifecycle, render capture, selection, and shared editing responsibilities into their current owners. Visual uses the shared writer with Source's CodeMirror view unmounted. The implementation reached this state before the released-version rollback and full release evidence were complete. The original release gates remain in force. [Outstanding qualification](stage-22.md#outstanding-release-evidence)

| Stage | Work in the current source and evidence |
| --- | --- |
| 10 | Anchor regressions became required assertions and long cold histories use batched replay. Release-runner timing remains open. [Operator notes](test-stage-10.md) · [Replay follow-up](test-next.md) |
| 11 | Reader extraction gave placement, review, navigation and preview responsibilities narrower owners. [Reader audit](reader-ownership.md) |
| 12 | The shipped Visual caller inventory guided pruning and selective language sharing. [Language inventory](language-inventory.md) |
| 13 | The old CodeMirror paper editor and its harness were retired. The later V2 typing fixture has also been retired. [Retirement evidence](legacy-visual.md) |
| 14–15 | The editing import guard, shared document session and browser controller landed. Source binding batches, guarded offscreen writes, Visual plans and bridge edits use the shared document core. [Editing contract](editing.md) |
| 16 | Local qualification and the seeded collaboration campaign ran. Remaining evidence includes released-version rollback, discussion and history interactions, anchor intent and cross-runtime cases, and isolated replay. [Qualification and open work](test-next.md) |
| 17 | The browser collaboration session retains history, revisions, and Visual recovery across editor unmounts. |
| 18 | Planned edits share preflight and commit logic. Offscreen writes validate the current path and binding. Bibliography imports plan related edits together, and Search stops when a replacement is refused. |
| 19 | Source and Visual refresh from the current binding and session revision. Edit history owns Visual undo grouping and boundaries. |
| 20 | Visual typing avoids redundant source and directory reads. The live multi-file typing benchmark records directory projection work. |
| 21 | Deployment inventory is shared by the suite and tier runners. The superseded browser pilot was removed. |
| 22 | Local qualification recorded results for the combined implementation at its reviewed revision. [Qualification record](stage-22.md) |
| 23 | The live binding and retained editing lifetime were simplified, offline recovery gained role-scoped caches and a recovery archive, and explicit Run and comparisons gained narrower owners. [Stage 23 evidence](stage-23.md) |
| 24 | Deployment coverage expanded for discussion, history, access changes and cross-client editing. The qualification record includes reproduction commands and limits. [Stage 24](stage-24.md) |
| 25 | Session, editing and preview boundaries were simplified, and unused renderer and editing paths were removed. [Stage 25](stage-25.md) |
| 26–32 | Insert, search, review, and candidate render guards were tightened. Live language coverage replaced legacy adapter coverage, and unused scanners and tokenizers were removed. [Stage 32](stage-32.md) |
| 33–40 | Recovery, Search, Insert, Rename and preview follow-ups address specific observable failures at existing ownership boundaries. [Stage 40](stage-40.md) |

Use one rollback rule throughout. Revert the last change and release the prior compatible build. Test the return in the same browser profile with its IndexedDB, service worker, cached offline shell, and pending work intact. The prior build must open and deliver pending edits once. Preserve recoverable local bytes and reconcile later confirmed server edits. A server backup is for a demonstrated server data incident, with document-scoped repair where possible.

Stop expanding a phase when its owner becomes a forwarding layer, duplicate mutable state grows, an invariant lacks behavioral evidence, or the change needs an unexplained storage or protocol migration. Retain useful completed extractions.
