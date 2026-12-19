import { patchLatexProse } from "./latex-prose.js";
import { acceptTexyonTail } from "../latex.js";
import { m } from "../paraglide/messages.js";
import { figureSyntaxReady, referencedFigures } from "../figure-references.js";
import { fillFigures, referenceFigures } from "../missing-figures.js";

// One render of the document, from the source in this tab.
//
// This is the long one, and it stays long on purpose: what it does is a
// single sequence -- gather the figures, take an identity for the tree,
// compile it, and hand whatever came back to the frame -- and every step of
// it has to be able to abandon the whole thing. Cutting it into pieces would
// mean threading the abandon through each of them.
//
// What a render must not do is finish over a newer one. There are three ways
// it can be overtaken: a newer ticket, a navigation (the document being
// looked at changed), and a source change. A render therefore captures all
// three when it starts and compares them again after every await, which is
// what `facts()` is for: it answers what is true *now*, not what was true
// when the render began, and the difference between those two is the whole
// subject of this file.
//
// It was the last thing left inside Reader.svelte that could not be
// imported. Its collaborators used to be free variables in the component,
// which is why it carried `typeof x !== "undefined"` guards: a test could
// only reach it by slicing its text out of the component and running it in a
// context that declared some of those names and not others. They are
// arguments now, and the guards are gone with them.

/** @typedef {ReturnType<ReturnType<typeof import("../project-session.js").createProjectSession>["tree"]> & { main?: string, assets?: Record<string, Uint8Array>, urls?: Record<string, string>, quartoResults?: { cells: unknown[], inlines?: unknown[], note?: string } | null, calepinResults?: { files: any[] } | null }} PreviewTree */
/** @typedef {{ disposed: boolean, navigation: number, source: number, everPainted: boolean, format: string, hasSession: boolean, paintsTheFrame: boolean, latexOutput: string, typstOutput: string, buildPreferences: { selection?: string, backend?: string, tool?: string, output?: string, [key: string]: unknown }, localExecution: boolean, runDirectory?: string, runResults?: { path?: string, updatedAt?: string, note?: string, cells?: unknown[], inlines?: unknown[], files?: any[] } | null, runDirectoryHas?: Set<string> | null, latexContinuous?: boolean, projectDigest?: string, viewerPage?: number }} PreviewFacts */
/** @typedef {Awaited<ReturnType<typeof import("../renderers.js").render>>} PreviewResult */
/** @typedef {ReturnType<typeof import("./render-status.svelte.js").createRenderStatus>} PreviewStatus */
/** @typedef {ReturnType<typeof import("./render-coordinator.js").createRenderCoordinator>} PreviewCoordinator */
/** @typedef {Pick<ReturnType<typeof import("./frame-preview.js").createFramePreview>, "publish" | "clear">} PreviewFrame */
/** @typedef {typeof import("../renderers.js")} PreviewRendererRegistry */
/** @typedef {ReturnType<typeof import("../diagnostics.js").painter>} PreviewDiagnostics */

/** @param {{
 * slug: string, coordinator: PreviewCoordinator, status: PreviewStatus, framePreview: PreviewFrame,
 * diagnostics: PreviewDiagnostics, renderers: PreviewRendererRegistry,
 * snapshotDigest: (tree: PreviewTree) => Promise<string>,
 * diagnosticContext: (item: NonNullable<PreviewResult["diagnostics"]>[number] | {severity: string, message: string}, tree: PreviewTree, identity: string) => NonNullable<PreviewResult["diagnostics"]>[number],
 * parseSynctex?: (data: Uint8Array | string, files: string[], main: string) => Promise<unknown>,
 * checkPdf?: (bytes: Uint8Array, options?: {format: string}) => Promise<Array<{severity: string, message: string}>>,
 * rememberPreview?: (path: string, page: { kind: "html", html: string, sources?: Array<string | null> } | { kind: "pdf", sha: string, bytes: Uint8Array }, identity: string) => void,
 * lastPage?: (path: string) => Promise<{ kind: string, identity?: string, bytes?: Uint8Array, html?: string, sources?: Array<string | null> } | null>,
 * onRendered?: (identity: string, projectDigest: string) => void, onEmpty?: () => void,
 * facts: () => PreviewFacts, tree: () => PreviewTree,
 * gather: (digests: Record<string, string>, options?: { urls?: boolean | "reference" }) => Promise<{ held: { assets: Record<string, Uint8Array>, urls: Record<string, string>, references: Array<{ sha: string, type: string, bytes: Uint8Array }> }, missing: string[] }>,
 * heading: (tree: PreviewTree) => Promise<string>, takeManual?: () => boolean, manualPending?: () => boolean,
 * onsynctex?: (map: unknown | null) => void, repaint?: () => void, send?: (message: { type: string, html?: string }) => void,
 * clearDebounce?: () => void, refreshFrame?: () => void, debug?: (message: string, ...details: unknown[]) => void,
 * }} options
 */
export function createPreviewRenderer({
  slug,
  coordinator,
  status,
  framePreview,
  diagnostics,
  renderers,
  snapshotDigest,
  diagnosticContext,
  parseSynctex,
  /// Checks a PDF the render produced and returns what is wrong with it.
  /// The caller decides whether to check at all; the default checks nothing.
  checkPdf = async (_bytes) => [],
  /// Writes the page that was just drawn for an entry path to the store that
  /// outlives this visit.
  rememberPreview = (_path, _page, _identity) => {},
  /// The page that store holds for an entry path, or null. The next visit to
  /// a document shows it while its engine loads and its source compiles.
  lastPage = async (_path) => null,
  onRendered = (_identity) => {},
  onEmpty = () => {},
  /// Everything about the page that a render has to re-read after an await.
  /// One call rather than one getter per fact, because they are read
  /// together and a render compares a whole moment against another whole
  /// moment.
  facts,
  /// The document as a renderer takes it.
  tree,
  /// The figures the tree names: `{ held, missing }`.
  gather,
  /// The document's title, for a renderer that wants one.
  heading,
  /// Whether this render was asked for by hand, and clearing that if so. Read
  /// at the one call site that reaches the compiler and cleared immediately,
  /// so it cannot linger onto an edit's ordinary debounced compile.
  takeManual = () => false,
  /// Whether a manual compile is waiting, without taking it: a render that is
  /// superseded before it compiles must leave the request for the next one.
  manualPending = () => false,
  /// The parsed SyncTeX map for the PDF just published, or null to drop the
  /// one being held.
  onsynctex = () => {},
  /// Asks for a fresh preview render, for a result that must be thrown away.
  repaint = () => {},
  /// A page to put in the frame directly, used only for the failure page.
  send = () => {},
  /// The debounced render that was pending, if one was: this is it.
  clearDebounce = () => {},
  /// The frame is showing something this render does not own.
  refreshFrame = () => {},
  /// A finished render on this computer whose HTML can be shared as results.
  /// It is fire-and-forget: the render does not wait for it.
  debug = () => {},
}) {
  /// The renders that finished during this visit, by entry path, newest last.
  /// A file whose source has not changed since comes back from here without a
  /// compile. The store behind `rememberPreview` covers the next visit; this
  /// covers switching back and forth within one.
  let prose = null;
  let patchedSource = -1;
  const proseKey = (at) => JSON.stringify([at.navigation, at.format, at.latexOutput, at.buildPreferences, at.localExecution, at.runDirectory, at.runResults?.updatedAt]);
  const proseTree = (value) => ({ main: value.main, texts: { ...value.texts }, digests: { ...value.digests } });
  const most = 8;
  /** @type {Map<string, { key: string, page: any, diagnostics: any[], latex: any, log: string, steps?: any[], synctex: unknown }>} */
  const finished = new Map();
  /// The one place a finished render is kept, in memory and in the store.
  /** @param {string} slot @param {string} path @param {{ key: string, page: any, diagnostics: any[], latex: any, log: string, steps?: any[], synctex: unknown }} done @param {string} identity */
  const keep = (slot, path, done, identity) => {
    // Delete first so the map's order is recency, then drop the oldest.
    finished.delete(slot);
    finished.set(slot, done);
    while (finished.size > most) finished.delete(finished.keys().next().value);
    rememberPreview(path, done.page, identity);
  };
  /// A page that can be handed to the frame again. Publishing transfers the
  /// buffer of a PDF, so every delivery gets its own copy.
  const fresh = (page) => (page.kind === "pdf"
    ? { ...page, bytes: new Uint8Array(page.bytes).slice() }
    : page);
  /// The one way a finished render reaches the frame, whether it was just
  /// compiled or kept from earlier.
  const show = (done, { identity, capturedProjectDigest, capturedSource }) => {
    status.succeeded();
    if (done.page.kind === "pdf") {
      onsynctex(done.synctex);
      framePreview.publish(fresh(done.page), capturedSource);
    } else framePreview.publish(done.page, capturedSource);
    onRendered(identity, capturedProjectDigest);
    if (capturedSource === facts().source) {
      diagnostics.rendered({ page: done.page.kind === "pdf" ? false : Boolean(done.page.html), diagnostics: done.diagnostics });
    }
  };

  /// Render once. `ticket` is the coordinator's; every guard below is against
  /// it and against the navigation and source captured at the start.
  /** @param {number} ticket */
  async function render(ticket) {
    const start = facts();
    debug("preview: paint requested", start.format, start.hasSession);
    if (start.disposed) return;
    // A render is happening, so a render that was merely scheduled is not.
    clearDebounce();
    // Every preview is compiled from the source in this tab. Results remain
    // in the frame only for the active view or an explicit user export.
    if (!start.paintsTheFrame) {
      refreshFrame();
      return;
    }
    const source = tree();
    const capturedNavigation = start.navigation;
    const capturedSource = start.source;
    const capturedProjectDigest = start.projectDigest || "";
    let identity = "";
    const format = renderers.previewFormatOf(source.main);
    // The saved output of a collaborator's run, for the draft to show under
    // its code cells. A Typst draft gets the files Calepin stored. Set on
    // every render so a stale one never lingers. Only the file the results
    // were made from gets them.
    const saved = start.runResults && start.runResults.path === source.main ? start.runResults : null;
    source.quartoResults = format === "quarto" && saved?.cells ? { cells: saved.cells, inlines: saved.inlines ?? null, note: saved.note } : null;
    source.calepinResults = format === "typst" && saved?.files ? { files: saved.files } : null;
    debug("preview: tree", source.main, format, Object.keys(source.texts || {}).length);
    // The collaboration session exists before its first document state arrives.
    // Rendering that placeholder used to call the renderer registry with an
    // empty format and permanently consume the initial paint.
    if (!source.main || !format) return;
    // A known main path distinguishes an intentionally empty document from
    // the pre-hydration placeholder above. Never leave the previous document
    // or its downloadable artifact on screen after select-all/delete.
    if (!String(source.texts?.[source.main] ?? "").trim()) {
      if (patchedSource > capturedSource) return;
      coordinator.commit(ticket);
      status.clearDocx();
      framePreview.clear?.();
      onRendered("", capturedProjectDigest);
      onEmpty();
      send({ type: "preview", html: "<!doctype html><meta charset=utf-8>" });
      diagnostics.rendered({ page: false, diagnostics: [] });
      return;
    }
    // The paged formats produce a flow page unless this browser has asked for
    // pages. Whether the source pane is open does not come into it: HTML is
    // the default output, and a reader is shown what an author is shown.
    const htmlPreview = (format === "typst" && start.typstOutput === "html")
      || (format === "latex" && start.latexOutput === "html");
    const markdownPdf = ["markdown", "quarto"].includes(format) && start.buildPreferences.output === "pdf";
    const paged = (renderers.producesPdf(format) && !htmlPreview) || markdownPdf;
    const slow = format === "latex";
    // A render on this computer runs the document's code, which can take a
    // minute, and gives no sign of its own: it says it is running whatever
    // the output, the way a paged compile does. Quarto and Typst never render
    // there from here: their code runs only on an explicit Run.
    const explicitRun = format === "quarto" || format === "typst";
    const announced = paged || htmlPreview
      || (!explicitRun && start.localExecution && start.buildPreferences?.backend === "local");
    // Compiling while typing: a result for older text is still worth showing.
    const continuousHtml = htmlPreview && format === "latex" && Boolean(start.latexContinuous);
    // Shared by both guard points so asset fetching and compilation reject
    // against the same captured navigation, source policy, and main path.
    const capturedMain = source.main;
    const guard = {
      ticket,
      capturedNavigation,
      capturedSource,
      strictSource: (slow && !continuousHtml) || format === "quarto",
      capturedMain: source.main,
    };
    const restoreProse = () => {
      const at = facts();
      if (!prose || patchedSource < 0 || at.disposed || !at.paintsTheFrame
          || capturedNavigation !== at.navigation || capturedSource !== at.source
          || capturedMain !== prose.tree.main || capturedMain !== tree().main || prose.key !== proseKey(at)) return false;
      framePreview.publish(prose.page);
      patchedSource = -1;
      onRendered(prose.identity, prose.projectDigest);
      return true;
    };
    try {
      // A manual render is the reader forcing a recompile, so it never takes
      // the shortcut below. It is only looked at here; the compile takes it.
      const manualWaiting = manualPending();
      /** @param {string} id */
      const keyOf = (id) => JSON.stringify([id, format, htmlPreview, markdownPdf, start.buildPreferences, start.localExecution, start.runDirectory ?? "", start.runResults?.updatedAt ?? "", [...(start.runDirectoryHas ?? [])].sort().join("\0")]);
      // Keep the two LaTeX views independently so a PDF build cannot evict the HTML preview.
      const slot = format === "latex" && htmlPreview ? `html\0${source.main}` : source.main;
      const held = finished.get(slot);
      /** @type {string | undefined} */
      let early;
      if (held && !manualWaiting) {
        // The identity depends on the texts, their digests and the main path,
        // not on the bytes of any figure, so taking it before the figures are
        // gathered gives the value the compile would have taken.
        early = await snapshotDigest(source);
        if (coordinator.superseded(guard) || facts().disposed) return;
        if (keyOf(early) === held.key) {
          // Unchanged since it was drawn: no spinner, no compile, no fetch.
          if (patchedSource > capturedSource) return;
          coordinator.commit(ticket);
          if (format === "latex" && htmlPreview && held.page.kind === "html") {
            prose = { key: proseKey(start), tree: proseTree(source), page: held.page, identity: early, projectDigest: capturedProjectDigest };
            patchedSource = -1;
          }
          if (held.latex) status.recordLatex(held.latex);
          else status.recordLog(held.log);
          status.recordSteps?.(held.steps);
          status.clearDocx();
          show(held, { identity: early, capturedProjectDigest, capturedSource });
          return;
        }
      }
      // An empty pane gets the last page this file drew rather than nothing
      // while the new one compiles. The stored page is not awaited here, so a
      // fast render is never delayed by it.
      if (!facts().everPainted && !(format === "latex" && !htmlPreview && start.buildPreferences.engine === "texyon")) {
        if (held) framePreview.publish(fresh(held.page));
        else {
          void lastPage(source.main).then((record) => {
            const at = facts();
            if (!record || at.disposed || capturedNavigation !== at.navigation || at.everPainted || !at.paintsTheFrame) return;
            framePreview.publish(record.kind === "pdf"
              ? { kind: "pdf", sha: record.identity, bytes: new Uint8Array(record.bytes).slice() }
              : { kind: "html", html: record.html, ...(Array.isArray(record.sources) ? { sources: record.sources } : {}) });
          }, () => {});
        }
      }
      // A LaTeX compile takes seconds rather than milliseconds, so the pane
      // says one is running. The last page that compiled stays up under it:
      // an author who is typing has something to look at, which is the whole
      // difference between this and a pane that blanks for four seconds.
      // The spinner starts before the figures are fetched, because fetching
      // them is part of the wait.
      if (announced) status.begin({ clearFailure: !facts().everPainted });
      // The figures, if this document has any. A figure not yet here is
      // awaited before the first compile that needs it, and the page that is
      // already up stays up meanwhile: rendering without them would produce a
      // document with holes in it and replace it a moment later, which reads
      // as a flicker rather than as progress.
      // The raster figures and PDFs a flow page refers to, which the frame
      // needs once. They travel with the page, and the frame sends them ahead
      // of the HTML that names them.
      let figures = [];
      if (Object.keys(source.digests || {}).length) {
        // Data URLs are only for flow pages that embed figures as HTML
        // (Markdown, Org, Quarto draft, authored HTML). Typst and LaTeX take
        // the bytes and ignore URLs, and a paged render never embeds them, so
        // those skip building the URLs. A flow page names its raster figures
        // and PDFs by reference instead, so each keystroke's HTML stays small.
        const needsUrls = !paged && format !== "typst" && format !== "latex";
        const { held, missing } = await gather(source.digests, { urls: needsUrls ? "reference" : false });
        debug("preview: assets", Object.keys(held.assets || {}).length, missing);
        if (coordinator.superseded(guard)) return;
        // A figure whose blob is unavailable draws as a placeholder below,
        // for every format: no render is blocked on a missing figure.
        source.assets = held.assets;
        // Authored figure URLs and cached Quarto output assets are both part
        // of this render. Keep both inventories when the figure collector
        // returns its authenticated blob URLs.
        source.urls = { ...(source.urls || {}), ...held.urls };
        figures = held.references ?? [];
      }
      // Every figure the document names resolves to something: a project
      // file, a figure of the last run, or a placeholder. Never a hole.
      const parsers = figureSyntaxReady(source);
      if (parsers) {
        await parsers;
        if (coordinator.superseded(guard)) return;
      }
      const { missing: missingFigures } = fillFigures(source, {
        references: referencedFigures(source),
        resultsFiles: saved?.files ?? null,
      });
      // The live flow page names run figures by reference, as project
      // figures, so its HTML does not carry their bytes on every keystroke.
      if (!paged && format !== "typst" && format !== "latex") figures = [...figures, ...await referenceFigures(source)];
      if (coordinator.superseded(guard)) return;
      // Keep a transient source identity for diagnostics and race checks. It
      // is never sent to the server as a rendering name; shared results are a
      // separate upload of a local run's output, which this person can turn off.
      // The figures only add `assets` and `urls`, which the digest does not
      // read, so a digest taken above is still this tree's identity.
      identity = early ?? await snapshotDigest(source);
      debug("preview: rendering", format, identity);
      if (facts().disposed) return;
      const manual = takeManual();
      let rendered;
      const title = await heading(source);
      if (facts().disposed) return;
      /** @type {{ manual?: boolean, format?: string, warmLatexml?: boolean }} */
      const options = { ...(manual ? { manual: true } : {}) };
      if (htmlPreview) options.format = "html";
      if (htmlPreview && format === "latex" && !manual) options.warmLatexml = true;
      const current = facts();
      // Run code is a switch that is off whenever a document opens and is
      // never stored. While it is off, a format set to this computer is
      // drawn by this browser's own renderer, and a document never runs on
      // this computer without consent. Quarto and Typst have no switch: they
      // are always drawn here as a draft, and their code runs only when Run
      // is pressed.
      const build = !explicitRun && current.localExecution ? current.buildPreferences : { ...current.buildPreferences, backend: "browser" };
      const liveTexyon = !manual && !htmlPreview && format === "latex"
        && build.engine === "texyon" && build.backend === "browser";
      const liveCurrent = () => {
        const at = facts();
        return !at.disposed && capturedNavigation === at.navigation
          && capturedSource === at.source && capturedMain === tree().main
          && at.paintsTheFrame && at.latexOutput !== "html"
          && at.buildPreferences.engine === "texyon"
          && at.localExecution === start.localExecution;
      };
      /** @type {import("../latex/texyon.js").TexyonPreview | undefined} */
      const texyonPreview = liveTexyon ? {
        viewport: [Math.max(0, (start.viewerPage || 1) - 1), Math.max(0, start.viewerPage || 1)],
        onTail: (pages, result) => {
          if (!coordinator.isCommitted(ticket) || !liveCurrent()) return;
          if (result) {
            acceptTexyonTail(rendered?.job?.generation, result);
            status.recordLatex({ ...rendered, ...result });
            diagnostics.rendered({ page: false, diagnostics: (result.diagnostics || []).map((item) => diagnosticContext(item, source, identity)) });
            if (result.ok) status.succeeded();
            else status.failed(result.diagnostics?.find((item) => item.severity === "error")?.message || result.log || m.preview_render_no_output());
          }
          if (pages.length) framePreview.publish({ kind: "texyon", pages, sha: identity }, capturedSource);
        },
      } : undefined;
      rendered = await renderers.render(source, title, { ...options, ...(texyonPreview ? { texyonPreview } : {}), buildPreferences: build, project: slug });
      debug("preview: result", Boolean(rendered?.pdf), rendered?.ok, rendered?.failure?.message || "");
      if (facts().disposed) return;
      // The compile queue merges jobs: this render may have been replaced by
      // another caller's (an agent's compile), and the result then describes
      // that tree. It is neither shown nor kept; the preview asks again.
      if (rendered?.compiledTree && rendered.compiledTree !== source) {
        debug("preview: result is for another tree, rendering again");
        repaint();
        return;
      }
      if (format === "latex" && !htmlPreview) status.recordLatex(rendered);
      // Every other format keeps its tool's output too, so a failed Quarto
      // or Typst run on this computer can show its whole log. Each render replaces the last one,
      // including with "" when this one produced none.
      else status.recordLog(rendered?.log || "");
      status.recordSteps?.(rendered?.steps);
      const { html, pdf, artifact, artifactKind, synctex, diagnostics: said, log, sources } = rendered;
      // Quarto and Typst figures can come from the author's Run directory, so
      // the editor's file warning is replaced by one that says which it is.
      const figureWarnings = (format === "quarto" || format === "typst")
        ? missingFigures.map((figure) => ({
          severity: "warning",
          message: start.runDirectoryHas?.has(figure.path)
            ? m.preview_render_figure_in_run_directory({ name: figure.name })
            : m.preview_render_figure_not_found({ name: figure.name }),
          file: figure.file, line: figure.line, column: 1, end_line: figure.line, end_column: 1,
        }))
        : [];
      // A PDF may be checked for accessibility, and its failures are errors on
      // this render. The check is awaited before the guard below, so a render
      // overtaken while it runs is discarded like any other.
      const checked = pdf ? await checkPdf(pdf, { format }) : [];
      const contextual = [...(said || []), ...figureWarnings, ...checked].map((item) => diagnosticContext(item, source, identity));
      // An in-flight preview may finish after another keystroke: HTML and
      // Typst may show that intermediate progress while the queued render
      // catches up. Navigation and main-file changes still invalidate it;
      // LaTeX keeps its strict source guard.
      if (format === "latex" && facts().buildPreferences.engine !== start.buildPreferences.engine) return;
      if (coordinator.superseded(guard)) {
        // Collaboration can emit a bookkeeping-only commit while a
        // slow compile is running. Accept the result when the canonical tree
        // is still byte-for-byte the one that produced it.
        const unchanged = format === "latex" && coordinator.isNewer(ticket)
          && capturedNavigation === facts().navigation
          && identity === await snapshotDigest(tree());
        if (!unchanged) return;
      }
      if (liveTexyon && !liveCurrent()) return;
      if (patchedSource > capturedSource) return;
      coordinator.commit(ticket);
      if (rendered.ok !== false && rendered.texyonPages?.length) {
        onsynctex(null);
        status.clearDocx();
        status.succeeded();
        framePreview.publish({ kind: "texyon", pages: rendered.texyonPages, sha: identity }, capturedSource);
        onRendered(identity, capturedProjectDigest);
        diagnostics.rendered({ page: false, diagnostics: contextual });
        return;
      }
      if (artifact && artifactKind === "docx" && rendered.ok !== false) {
        const buffer = artifact.buffer
          ? artifact.buffer.slice(artifact.byteOffset, artifact.byteOffset + artifact.byteLength)
          : artifact;
        status.recordDocx({
          bytes: new Uint8Array(buffer.slice(0)),
          snapshot: identity,
          source: capturedSource,
          navigation: capturedNavigation,
        });
      } else if (artifactKind !== "docx") status.clearDocx();
      // A render carries `html` or `pdf`, and the reader posts whichever it
      // has. The page is what the document says now, so every error said
      // about an earlier state of it is cleared at once, and the warnings that
      // came with it are painted on the same slow schedule the errors are, so
      // that a font name half typed does not flash a badge on every
      // keystroke.
      if ((pdf || typeof html === "string") && !(format === "latex" && htmlPreview && rendered.ok === false && patchedSource >= 0)) {
        const buffer = pdf?.buffer ? pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) : pdf;
        const done = {
          key: keyOf(identity),
          page: pdf
            ? { kind: /** @type {const} */ ("pdf"), sha: identity, bytes: new Uint8Array(buffer.slice(0)) }
            : { kind: /** @type {const} */ ("html"), html, ...(Array.isArray(sources) ? { sources } : {}), ...(figures.length ? { figures } : {}) },
          diagnostics: contextual,
          latex: format === "latex" && !htmlPreview ? rendered : null,
          log: rendered?.log || "",
          steps: rendered?.steps || [],
          synctex: null,
        };
        if (format === "latex" && htmlPreview && !pdf && rendered.ok !== false) {
          prose = { key: proseKey(start), tree: proseTree(source), page: done.page, identity, projectDigest: capturedProjectDigest };
          patchedSource = -1;
        }
        show(done, { identity, capturedProjectDigest, capturedSource });
        if (rendered.ok !== false) keep(slot, source.main, done, identity);
        // SyncTeX is navigation metadata, not part of the rendered page.
        // Large maps can take long enough to decompress and index that
        // awaiting them here left a finished PDF behind the placeholder.
        if (pdf && format === "latex" && synctex && parseSynctex) {
          void parseSynctex(synctex, Object.keys(source.texts || {}), source.main).then((parsed) => {
            // The same map serves the next visit, if this render is still the
            // one kept for the file.
            if (finished.get(slot) === done) done.synctex = parsed;
            const at = facts();
            if (!at.disposed && coordinator.isCommitted(ticket)
                && capturedNavigation === at.navigation && capturedSource === at.source) {
              onsynctex(parsed);
            }
          }).catch(() => {
            // The PDF remains useful when optional source mapping is invalid.
          });
        }
        return;
      }
      if (artifactKind === "docx" && artifact && rendered.ok !== false) {
        status.succeeded();
        diagnostics.rendered({ page: false, diagnostics: contextual });
        return;
      }
      restoreProse();
      // No new page: an already painted page stays up transiently while the
      // diagnostics for the current source settle.
      if (capturedSource !== facts().source) return;
      // A log the parser found nothing in is still the only account there
      // is of what happened, and its last lines are where an engine says
      // why it stopped.
      const hasError = contextual.some((item) => item.severity !== "warning");
      const reason = hasError
        ? ""
        : rendered.failure?.message || (log || "").trim().split("\n").slice(-12).join("\n")
          || m.preview_render_no_output();
      const failed = hasError
        ? contextual
        : [...contextual, diagnosticContext({ severity: "error", message: reason }, source, identity)];
      status.failed(reason);
      diagnostics.rendered({ page: false, diagnostics: failed });
      if (reason) console.error(`${format}: could not render:`, reason);
      // Unless nothing was ever painted, the frame gets a transient failure
      // page for flow formats; paged formats use the source and diagnostics
      // pane below.
      if (!facts().everPainted) {
        const page = await renderers.failurePage(await heading(source), format).catch(() => null);
        const at = facts();
        if (!at.disposed && page && coordinator.atLeastCommitted(ticket) && capturedNavigation === at.navigation) {
          send({ type: "preview", html: page });
        }
      }
    } catch (error) {
      // Not a document that did not compile: a renderer that could not be
      // fetched, which is this page's problem rather than the author's.
      const at = facts();
      const stillCurrent = capturedNavigation === at.navigation
        && (!(paged || slow) || continuousHtml || capturedSource === at.source);
      if (coordinator.isNewer(ticket) && stillCurrent && error.name !== "Superseded") {
        // The same string the status is set to, said once: what the reader is
        // told and what the diagnostics record must not be able to differ.
        const reason = String(error.message || m.preview_render_could_not_render());
        restoreProse();
        status.failed(reason);
        console.error(`${format}: could not render:`, error);
        diagnostics.rendered({
          page: false,
          diagnostics: [diagnosticContext({ severity: "error", message: reason }, source, identity)],
        });
      }
    } finally {
      // Only the newest render owns the spinner. An older one finishing
      // afterwards must not turn it off under a newer one. This render may
      // have committed its own ticket by now, so the test is "nothing newer
      // committed", not "not yet committed".
      if (announced && coordinator.atLeastCommitted(ticket)) status.finish();
    }
  }
  render.patchProse = () => {
    const at = facts();
    if (!prose || at.disposed || !at.paintsTheFrame || at.format !== "latex" || at.latexOutput !== "html" || manualPending() || prose.key !== proseKey(at)) return false;
    const html = patchLatexProse(prose.tree, proseTree(tree()), prose.page.html, prose.page.sources);
    if (html === null) return false;
    onRendered("", "");
    patchedSource = at.source;
    framePreview.publish({ ...prose.page, html }, at.source);
    return true;
  };
  return render;
}
