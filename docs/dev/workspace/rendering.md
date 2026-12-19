# Rendering and execution in the workspace

The workspace needs a preview service that can outlive a visible reader pane and can answer an export or an agent request without borrowing the currently selected tab. The proposed `PreviewController` owns scheduling, capture, rendering, results, and publication for one project session. A pane subscribes to its state and supplies view information such as the visible PDF page. The controller may run with no pane attached. A detached pane must not cancel a user requested export or Run.

This is a boundary change, not a new engine. `web/src/lib/reader/preview-render.js` currently gathers figures, computes `snapshotDigest`, calls `renderers.render`, checks diagnostics, and publishes to `framePreview`. `web/src/lib/reader/render-coordinator.js` serializes paints and tracks ticket, navigation, source, and main path. `web/src/lib/reader/exports.js` performs a separate export build. `web/src/lib/renderers.js` selects the existing browser or local route. Move orchestration behind the controller in small steps, keeping those adapters initially.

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

These are domain shapes, not a wire format. The capture digest is computed after the tree and configuration are frozen. A request never reopens the active document to fill in a missing field. `sourceRevision` is used for display freshness, while `digest` establishes input identity and cache reuse. A result must carry the request ID and capture digest that actually ran. This matters because `web/src/lib/latex.js` can merge queued calls and reports `compiledTree`, which `preview-render.js` currently checks before painting.

The controller exposes `capture(entry)`, `request(request)`, `subscribe(entry, listener)`, and `dispose()`. It also exposes explicit `run` and `export` operations that create their own requests. It can own several entry paths in one project, but each published preview state is keyed by entry, target, and configuration. The visible pane only asks for the currently selected state. A tab change does not rewrite a request for another entry.

## Scheduling and publication

Preview requests can be coalesced by entry and target. A new edit replaces a queued preview for that slot, while an in flight build may finish. Manual builds, exports, Run, and agent requests retain their captured input and their own completion promises. They must not be silently relabeled as a newer preview. The controller admits work through the existing renderer queues and worker boundaries rather than assuming compilation is preemptible. A canceled request stops publication and releases its waiter promptly. Cancellation is passed through when supported, including `latex.cancel()` or the local bridge abort, but a worker that cannot stop may still finish and must be ignored by request identity.

Freshness and starvation need separate rules. A preview result can be cached even if the user has typed again. HTML and Typst may display a completed intermediate page while a newer preview waits, matching the current behavior in `preview-render.js`. A slow paged LaTeX result remains strict unless its source digest still equals the live tree, the current bookkeeping only exception. Navigation, entry change, configuration change, and disposal always reject publication into the selected frame. The queue must eventually start the newest captured preview after a running build, even during steady typing. The UI may retain the last good page with a busy indicator, as it does today, but it must label stale output by the capture it represents. Export and agent completions go to their callers even if another pane is active.

The baseline advanced after this chapter's starting commit. `web/src/lib/reader/latex-prose.js` at `c5aa54b21` patches a uniquely matched plain prose line into an existing LaTeXML paragraph and schedules a full conversion to reconcile it. Preserve this provisional publication path in the controller. It is a view event derived from the prior HTML capture and the new source capture, never a completed render or export cache entry. The full LaTeXML result replaces it when ready. A failed unique match or an edit involving TeX syntax falls back to the normal conversion schedule. The cadence and opt out documented in `docs/architecture/rendering.md` must survive extraction.

One request has one terminal outcome. Partial output is an event on the same request, never a second successful result. A terminal failure does not erase a previously good preview unless the source is intentionally empty. Diagnostics attach to the capture that produced them, and the active editor only paints them when its entry and source identity still match. The existing contextual mapping and PDF checking in `preview-render.js` remain the adapters for this rule.

## TeXyoN and other engines

TeXyoN already yields viewport pages and later tail pages through `web/src/lib/latex/texyon.js`. Its callback in `preview-render.js` checks the committed ticket, navigation, source, main, engine, output mode, and local execution setting. The controller should translate these into `partialPages(requestId, captureDigest, pages)` and `tail(requestId, ...)` events. A subscriber may display early pages only while that request owns its preview slot. The tail can update pages, diagnostics, and status only for the same capture. A full manual or export build keeps its captured tree in the LaTeX queue, as `latex.js` already does. A later edit must not turn its PDF into a PDF of later text.

The renderer registry stays in `web/src/lib/renderers.js`. `web/src/lib/renderer-client.js` maintains workers per module and stages render tree deltas between calls. The controller must preserve worker order and pass a stable tree per call. It must not infer worker isolation from a pane boundary. Renderer settings and module URLs captured for historical renders remain part of the request. Browser LaTeX PDF, LaTeXML HTML, Typst, Markdown, Org, authored HTML, and Quarto draft continue through the existing routes. No general execution path is added to a preview.

## Run and saved results

Quarto and Typst preview as drafts. Their code runs only on explicit Run. The current preview renderer forces the browser backend for these formats and injects saved Quarto cells or Calepin files only when the saved result path matches the main file. `web/src/lib/reader/exports.js` separately treats an export with a configured Run directory as an explicit local build. The new controller keeps those choices. `run(entry, capture)` issues a local job against the captured tree only after the user action and existing local capability and consent checks. It records the returned artifacts, logs, provenance, and result files under the source identity. A newly edited draft may show older saved results with their own revision, but it must not imply that cells ran again. Selecting a different entry must not attach those results to it.

The Run directory is an input to the local job and to figure lookup, not a directory silently synchronized into the browser project. Keep the current warning distinction from `web/src/lib/reader/run-directory.js` and `preview-render.js` for a figure present in the Run directory versus a missing figure. A local job that fails still produces a visible log and diagnostics. Results are shared only through the existing results path and its current user choice. The controller does not upload a preview merely because a local process completed.

## Export and agent requests

An export starts with a new capture and invokes the existing availability rules and `exportFile` conversion paths. It returns a Blob, filename, diagnostics, and input digest to its caller. It may reuse a preview only when entry, target, capture digest, renderer configuration, and Run result revision all match. The current `previewCurrent` boolean in `exports.js` should become this exact identity check. HTML export still inlines figure references and blob URLs. PDF and DOCX retain the Pandoc, Typst, LaTeX, Org, and local routes already selected there. A failed export reports its own error without replacing the frame. Export cancellation cannot delete an artifact already downloaded by the browser.

An agent render remains a bounded, correlated request. `web/src/lib/agent-client.svelte.js` handles `preview_request` and returns `preview_result`. `crates/librepaper-server/src/server/chat/hub.rs` correlates a request ID and expected candidate identity. `crates/librepaper-server/src/server/mcp/render.rs` creates candidate render requests. The controller can serve that browser request from an immutable candidate capture, with its own result and diagnostic limits, without selecting the candidate in the visible workspace. It must report the captured candidate revision and request ID actually rendered. The server's existing authorization, timeout, and correlation checks remain authoritative. No new agent ability to execute local code follows from permission to ask for a preview.

## Cache, frame, and diagnostics

Cache entries are keyed by source digest, entry, target, renderer configuration, build preferences, and saved result revision. A small in memory recent preview cache and the last page store can remain, following `preview-render.js`. Partial TeXyoN pages are not a reusable completed artifact. Cached PDFs need copied buffers before transfer to a frame, as the current `fresh` helper does. An export cache may contain bytes only when its exact inputs and route match. Eviction changes performance, never semantics.

`web/src/lib/reader/frame-preview.js` publishes HTML, PDF, and TeXyoN pages to the isolated frame. The controller supplies content and a generation, while the frame adapter owns message delivery and source mapping. The frame is a renderer of untrusted document content, not an authority on workspace state. Its messages must be checked against the current frame generation before updating selection, navigation, or diagnostics. The controller must not put project credentials into authored HTML or asset URLs. Existing reference based figure delivery and the isolated documents origin remain in place.

Consider a page switch during PDF compilation, a source edit during asset gathering, an export while preview is compiling, an agent candidate request during a manual build, a late TeXyoN tail after engine change, and a Run result arriving after the document has been edited. In each case the captured request completes or cancels under its own identity. Only the subscriber whose current slot still accepts that identity receives a paint. The logs and diagnostics remain inspectable with the result, even when the active editor has moved on.

## Migration and evidence

First wrap the present `createRenderCoordinator` and `createPreviewRenderer` in a controller facade without changing scheduling. Move capture construction and identity comparison into a pure module. Then route pane preview, export, and agent requests through that facade one at a time, leaving `renderers.render` and the existing export functions as adapters. Finally let a workspace own the controller independently of any pane. Each step is reversible by switching the caller back to its existing function. Do not change the server protocol during this migration.

Focused tests should cover capture immutability after edits, cache keys across result and configuration changes, preview coalescing without starving the latest input, retained manual and export captures, cancellation after a worker response, strict LaTeX and intermediate HTML publication, late TeXyoN tails, Run result path matching, exact export reuse, and agent request correlation. Existing seams include `web/tests/unit/preview-render.mjs`, `web/tests/unit/render-coordinator.mjs`, the renderer and export unit tests, and the chat hub tests in `crates/librepaper-server/src/server/chat/mod.rs`. Browser tests should check frame generation and stale message rejection when that adapter moves. Run the checks required by the changed files at each implementation stage, with no broad suite added for this document.
