# Rendering and execution in the workspace

Rendering orchestration can be simplified around the existing reader services. Begin by extracting input capture and result identity from `web/src/lib/reader/preview-render.js`, then compose the existing coordinator and renderer behind a small service. Do not introduce multi-workspace rendering or a general-purpose `PreviewController` until the current singleton renderer configuration and queue ownership support it. Exports, explicit Run, preview, and agent compilation have distinct policies and must keep their existing callers and permissions during extraction. The staged implementation order and rollback rule are in [work-order.md](work-order.md).

Keep the existing engines. `web/src/lib/reader/preview-render.js` currently gathers figures, computes `snapshotDigest`, calls `renderers.render`, checks diagnostics, and publishes to `framePreview`. `web/src/lib/reader/render-coordinator.js` serializes paints and tracks ticket, navigation, source, and main path. `web/src/lib/reader/exports.js` performs a separate export build. `web/src/lib/renderers.js` selects the existing browser or local route. Move orchestration behind the controller in small steps, keeping those adapters initially.

## Captures and requests

A render request names an immutable input capture and an output purpose. The capture contains copied text, settings, asset digests and bytes or stable blob references, main path, build preferences, output choice, and a reference to the saved Run result selected for that entry path. Its identity includes renderer configuration and relevant Run result revision. It must not contain a mutable editor tree, a live `Set`, or URLs whose contents can change under the same identity. Asset collection can complete after capture, but its resolved bytes must match the captured digests. A missing asset becomes the current placeholder and warning, never an unrecorded substitution.

```ts
type RenderPurpose = "preview" | "manual" | "export" | "agent" | "run-draft"
type RenderTarget = "html" | "pdf" | "docx"
type RenderCapture = Readonly<{
  project: string
  entry: string
  sourceRevision: string
  digest: string
  tree: Readonly<RenderTree>
  preferences: Readonly<BuildPreferences>
  runResultRevision: string | null
  rendererConfiguration: Readonly<RendererConfiguration>
}>
type RenderRequest = Readonly<{
  id: string
  purpose: RenderPurpose
  target: RenderTarget
  capture: RenderCapture
  signal: AbortSignal
  view?: Readonly<{ page: number }>
}>
type RenderResult = Readonly<{
  requestId: string
  captureDigest: string
  output: HtmlOutput | PdfOutput | DocxOutput | null
  diagnostics: readonly Diagnostic[]
  log: string
  provenance: RendererProvenance | null
}>
```

These types stay internal. The capture identity must cover the exact source tree and every input relevant to the selected route. Keep document identity, source revision, project digest, renderer input identity, and frame generation distinct. Existing project digests do not include every renderer setting, so neither a project digest nor an ETag alone proves render equivalence. A result carries the request ID and actual compiled input. `web/src/lib/latex.js` reports `compiledTree`, but queue behavior differs by engine. In particular, distinct full build inputs can be coalesced for engines other than TeXyoN. An export must compare the returned compiled input with its captured input before accepting output. Reproduce and fix that correctness issue in an independent change before extracting export orchestration. Cancellation also needs per-caller behavior because `latex.cancel()` currently affects global queued and running work.

The initial service can expose capture and request operations for the current reader entry. Keep preview selection separate from editable-file selection. The current preview target also supports locked entries and includers. Do not promise multiple simultaneous workspaces while renderer workers and settings remain shared singleton state.

## Scheduling and publication

Preview requests can be coalesced by entry and target. A new edit replaces a queued preview for that slot, while an in flight build may finish. Manual builds, exports, Run, and agent requests retain their captured input and their own completion promises. They must not be silently relabeled as a newer preview. The controller admits work through the existing renderer queues and worker boundaries rather than assuming compilation is preemptible. A canceled request stops publication and releases its waiter promptly. Cancellation is passed through when supported, including local bridge abort where it is supported. `latex.cancel()` is global and cannot safely represent one caller canceling while preserving another export or preview. Until per-caller cancellation is established, do not invoke it as if requests were isolated. A worker that cannot stop may finish and its result must be ignored by request identity.

Freshness and starvation need separate rules. A preview result can be cached even if the user has typed again. Preserve the existing per-format freshness and scheduling rules in `preview-render.js`. HTML and Typst can display some completed intermediate pages. LaTeX HTML, Quarto, paged LaTeX, and PDF routes have additional source and main-file checks. Preserve the editor-ahead-of-projection behavior and the locked-entry and includer rules in `Reader.svelte` and `reader/preview-target.svelte.js`. A slow paged LaTeX result remains strict unless its source digest still equals the live tree after a bookkeeping-only change. Navigation, entry change, configuration change, and disposal always reject publication into the selected frame. The queue must eventually start the newest captured preview after a running build, even during steady typing. The UI may retain the last good page with a busy indicator, as it does today, without adding new stale-output labels as part of an extraction. Any label or stricter publication policy needs its own behavior change and acceptance review. Export and agent completions go to their callers even if another pane is active.

`web/src/lib/reader/latex-prose.js` at `c5aa54b21` patches a uniquely matched plain prose line into an existing LaTeXML paragraph and schedules a full conversion to reconcile it. Preserve this provisional publication path in the controller. It is a view event derived from the prior HTML capture and the new source capture, never a completed render or export cache entry. The full LaTeXML result replaces it when ready. A failed unique match or an edit involving TeX syntax falls back to the normal conversion schedule. The cadence and opt out documented in `docs/architecture/rendering.md` must survive extraction.

One request has one terminal outcome. Partial output is an event on the same request, never a second successful result. A terminal failure does not erase a previously good preview unless the source is intentionally empty. Diagnostics attach to the capture that produced them, and the active editor only paints them when its entry and source identity still match. The existing contextual mapping and PDF checking in `preview-render.js` remain the adapters for this rule.

## TeXyoN and other engines

TeXyoN already yields viewport pages and later tail pages through `web/src/lib/latex/texyon.js`. Its callback in `preview-render.js` checks the committed ticket, navigation, source, main, engine, output mode, and local execution setting. The controller should translate these into `partialPages(requestId, captureDigest, pages)` and `tail(requestId, ...)` events. A subscriber may display early pages only while that request owns its preview slot. The tail can update pages, diagnostics, and status only for the same capture. A full manual or export build keeps its captured tree in the LaTeX queue, as `latex.js` already does. A later edit must not turn its PDF into a PDF of later text.

The renderer registry stays in `web/src/lib/renderers.js`. `web/src/lib/renderer-client.js` maintains workers per module and stages render tree deltas between calls. The controller must preserve worker order and pass a stable tree per call. It must not infer worker isolation from a pane boundary. Renderer settings and module URLs captured for historical renders remain part of the request. Browser LaTeX PDF, LaTeXML HTML, Typst, Markdown, Org, authored HTML, and Quarto draft continue through the existing routes. No general execution path is added to a preview.

## Run and saved results

Quarto and Typst preview as drafts. Their code runs only on explicit Run. The current preview renderer forces the browser backend for these formats and injects saved Quarto cells or Calepin files only when the saved result path matches the main file. `web/src/lib/reader/exports.js` separately treats an export with a configured Run directory as an explicit local build. The new controller keeps those choices. `run(entry, capture)` issues a local job against the captured tree only after the user action and existing local capability and consent checks. It records the returned artifacts, logs, provenance, and result files under the source identity. A newly edited draft may show older saved results with their own revision, but it must not imply that cells ran again. Selecting a different entry must not attach those results to it.

The Run directory supplies local job inputs and figures. Keep it outside browser project synchronization. Keep the current warning distinction from `web/src/lib/reader/run-directory.js` and `preview-render.js` for a figure present in the Run directory versus a missing figure. A local job that fails still produces a visible log and diagnostics. Results are shared only through the existing results path and its current user choice. The controller does not upload a preview merely because a local process completed.

## Export and agent requests

An export starts with a new capture and invokes the existing availability rules and `exportFile` conversion paths. It returns a Blob, filename, diagnostics, and input digest to its caller. It may reuse a preview only when entry, target, capture digest, renderer configuration, and Run result revision all match. The current `previewCurrent` boolean in `exports.js` should become this exact identity check. HTML export still inlines figure references and blob URLs. PDF and DOCX retain the Pandoc, Typst, LaTeX, Org, and local routes already selected there. A failed export reports its own error without replacing the frame. Export cancellation cannot delete an artifact already downloaded by the browser.

An agent render remains a bounded, correlated request. `web/src/lib/agent-client.svelte.js` handles `preview_request` and returns `preview_result`. The live `compile_request` path through `web/src/lib/agent-compile.js` is separate and must also be inventoried. Preserve its current requirements that the requested file is the previewed file, no Run job is already active, and the owner currently allows agent execution. A captured tree identifies compile input, while permission, desktop availability, working-directory validity, and consent must be checked again when execution begins. `crates/librepaper-server/src/server/chat/hub.rs` correlates a request ID and expected candidate identity. `crates/librepaper-server/src/server/mcp/render.rs` creates candidate render requests. The controller can serve that browser request from an immutable candidate capture, with its own result and diagnostic limits, without selecting the candidate in the visible workspace. It must report the captured candidate revision and request ID actually rendered. The server's existing authorization, timeout, and correlation checks remain authoritative. No new agent ability to execute local code follows from permission to ask for a preview.

## Cache, frame, and diagnostics

Cache entries must include at least every input used by the current `snapshotDigest` key in `preview-render.js`, including local execution, Run directory settings and Run-directory figure availability, as well as source tree, entry, target, renderer configuration, build preferences, and saved result revision. Add new key inputs only when tied to actual route behavior. A small in memory recent preview cache and the last page store can remain, following `preview-render.js`. Partial TeXyoN pages are not a reusable completed artifact. Cached PDFs need copied buffers before transfer to a frame, as the current `fresh` helper does. An export cache may contain bytes only when its exact inputs and route match. Eviction changes performance, never semantics.

`web/src/lib/reader/frame-preview.js` publishes HTML, PDF, and TeXyoN pages to the isolated frame. The rendering service supplies content and the frame adapter owns message delivery and source mapping. Treat render acceptance, delivery to the frame, and completion of frame drawing as separate events. Preserve the existing ready handshake. Selection and diagnostics must refer to the projection actually displayed, and stale frame messages must not be interpreted against newer source. Add generation checks only where the current protocol can carry and validate them. The frame renders untrusted document content and has no authority over workspace state. Its messages must be checked against the current frame generation before updating selection, navigation, or diagnostics. The controller must not put project credentials into authored HTML or asset URLs. Existing reference based figure delivery and the isolated documents origin remain in place.

Consider a page switch during PDF compilation, a source edit during asset gathering, an export while preview is compiling, an agent candidate request during a manual build, a late TeXyoN tail after engine change, and a Run result arriving after the document has been edited. In each case the captured request completes or cancels under its own identity. Only the subscriber whose current slot still accepts that identity receives a paint. The logs and diagnostics remain inspectable with the result, even when the active editor has moved on.

## Migration and evidence

Follow [work-order.md](work-order.md). First record current route policies and reproduce the queued LaTeX export identity issue as a standalone investigation. Fix it independently if confirmed, with a regression case and caller-scoped cancellation. Next extract pure input capture and identity checks while preserving the existing per-format scheduling and freshness policies. Keep existing preview and export entry points until the new boundary returns equivalent results. Integrate `preview_request` and `compile_request` under their current distinct authorization and consent rules. Keep worker delta staging and frame readiness semantics. Roll back an extraction by reverting and releasing the previous client, then verify same-profile offline-shell and pending-work recovery. Do not change the server protocol or persistent document format in this work.

Focused tests should cover capture immutability after edits, cache keys for every current key input, preview coalescing without starving the latest input, retained manual and export captures, caller cancellation, per-format source freshness, late TeXyoN tails, Run result path matching, actual compiled input at the export boundary, and both `preview_request` and `compile_request` correlation and authorization. Existing seams include `web/tests/unit/reader-preview.mjs`, `web/tests/unit/reader-races.mjs`, the renderer and export unit tests, and the chat hub tests in `crates/librepaper-server/src/server/chat/mod.rs`. Browser tests should check frame generation and stale message rejection when that adapter moves. Run the checks required by the changed files at each implementation stage, with no broad suite added for this document.
