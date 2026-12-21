import { patchLatexProse } from "./latex-prose.js";
import { acceptTexyonTail } from "../latex.js";
import { m } from "../paraglide/messages.js";
import { figureSyntaxReady, referencedFigures } from "../figure-references.js";
import { fillFigures, referenceFigures } from "../missing-figures.js";
import { attachRenderFigures, captureRenderMaps } from "../render-tree.js";
import { captureRenderInput } from "./render-identity.js";
import { emptyRefs, refsFromAux, refsFromLatexmlHtml, refsFromQuartoHtml, refsFromTypstHtml, tableFromEntries } from "./preview-refs.js";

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
/** @typedef {{ disposed: boolean, navigation: number, source: number, everPainted: boolean, format: string, hasSession: boolean, paintsTheFrame: boolean, latexOutput: string, typstOutput: string, buildPreferences: { selection?: string, backend?: string, tool?: string, output?: string, [key: string]: unknown }, localExecution: boolean, buildsHere?: boolean, mayEdit?: boolean, suggestOnly?: boolean, desktop?: boolean, runDirectory?: string, runResults?: { path?: string, updatedAt?: string, note?: string, cells?: unknown[], inlines?: unknown[], files?: any[] } | null, runDirectoryHas?: Set<string> | null, latexContinuous?: boolean, projectDigest?: string, viewerPage?: number }} PreviewFacts */
/** @typedef {Awaited<ReturnType<typeof import("../renderers.js").render>>} PreviewResult */
/** @typedef {ReturnType<typeof import("./render-status.svelte.js").createRenderStatus>} PreviewStatus */
/** @typedef {ReturnType<typeof import("./render-coordinator.js").createRenderCoordinator>} PreviewCoordinator */
/** @typedef {Pick<ReturnType<typeof import("./frame-preview.js").createFramePreview>, "publish" | "clear">} PreviewFrame */
/** @typedef {typeof import("../renderers.js")} PreviewRendererRegistry */
/** @typedef {ReturnType<typeof import("../diagnostics.js").painter>} PreviewDiagnostics */

/// The reference table a page's own output carries, or null when the page
/// has none to read (TeXyoN, Org and PDF Typst pages). Its positions refer to
/// the texts it was compiled from, so this is called once, when the render
/// produces the page, with those texts; never later against the current ones.
/** @param {any} page @param {{ format: string, texts?: Record<string, string> }} refs */
function readTable(page, { format, texts }) {
  try {
    if ((format === "markdown" || format === "quarto") && page.kind === "html") return refsFromQuartoHtml(page.html);
    if (format === "typst" && page.kind === "html") return refsFromTypstHtml(page.html, texts ?? {}, page.sources ?? null);
    if (format === "latex" && page.kind === "html") return refsFromLatexmlHtml(page.html, texts ?? {}, page.sources ?? null);
    if (format === "latex" && Array.isArray(page.aux)) return refsFromAux(page.aux);
  } catch {
    // A page whose output cannot be read simply has no table.
  }
  return null;
}

/// The table stored with a page. `refs` is null for a page with no table to
/// read, and absent for a record written before tables were stored. That
/// record is read as having no references, not extracted again against the
/// texts of today, which may describe a different source.
/** @param {any} page */
function tableOf(page) {
  if (!page) return null;
  return page.refs === undefined ? emptyRefs() : page.refs;
}

/** @param {{
 * slug: string, coordinator: PreviewCoordinator, status: PreviewStatus, framePreview: PreviewFrame,
 * diagnostics: PreviewDiagnostics, renderers: PreviewRendererRegistry,
 * snapshotDigest: (tree: PreviewTree) => Promise<string>,
 * diagnosticContext: (item: NonNullable<PreviewResult["diagnostics"]>[number] | {severity: string, message: string}, tree: PreviewTree, identity: string) => NonNullable<PreviewResult["diagnostics"]>[number],
 * parseSynctex?: (data: Uint8Array | string, files: string[], main: string) => Promise<unknown>,
 * checkPdf?: (bytes: Uint8Array, options?: {format: string}) => Promise<Array<{severity: string, message: string}>>,
 * rememberPreview?: (path: string, page: { kind: "html", html: string, sources?: Array<string | null>, refs?: unknown } | { kind: "pdf", sha: string, bytes: Uint8Array, refs?: unknown }, identity: string) => void,
 * lastPage?: (path: string) => Promise<{ kind: string, identity?: string, bytes?: Uint8Array, html?: string, sources?: Array<string | null>, aux?: string[], refs?: unknown } | null>,
 * onRendered?: (identity: string, projectDigest: string) => void, onEmpty?: () => void,
 * onRefs?: (table: unknown | null, info: { main: string, identity: string }) => void,
 * facts: () => PreviewFacts, tree: () => PreviewTree,
 * gather: (digests: Record<string, string>, options?: { urls?: boolean | "reference" }) => Promise<{ held: { assets: Record<string, Uint8Array>, urls: Record<string, string>, references: Array<{ sha: string, type: string, bytes: Uint8Array }> }, missing: string[] }>,
 * heading: (tree: PreviewTree) => Promise<string>,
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
  /// The reference table the page just shown was read from, or null when the
  /// page carries none. The caller keeps it for the file the page belongs to.
  onRefs = (_table, _info) => {},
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
  const proseTree = (value) => ({ main: value.main, ...captureRenderMaps(value) });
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
  const show = (done, { identity, capturedProjectDigest, capturedSource, main }) => {
    status.succeeded();
    if (done.page.kind === "pdf") {
      onsynctex(done.synctex);
      framePreview.publish(fresh(done.page), capturedSource, identity);
    } else framePreview.publish(done.page, capturedSource, identity);
    onRendered(identity, capturedProjectDigest);
    onRefs(tableOf(done.page), { main, identity });
    if (capturedSource === facts().source) {
      diagnostics.rendered({ page: done.page.kind === "pdf" ? false : Boolean(done.page.html), diagnostics: done.diagnostics });
    }
  };

  /** @param {PreviewFacts} at */
  function capture(at) {
    const liveTree = tree();
    const format = renderers.previewFormatOf(liveTree.main);
    const htmlPreview = (format === "typst" && at.typstOutput === "html")
      || (format === "latex" && at.latexOutput === "html");
    const markdownPdf = ["markdown", "quarto"].includes(format) && at.buildPreferences.output === "pdf";
    return captureRenderInput({ facts: at, tree: liveTree, format, htmlPreview, markdownPdf });
  }

  /// A manual request already owns a snapshot. An automatic preview reads
  /// the live source when it starts, so typing bursts can share one render.
  /** @param {number} ticket @param {ReturnType<typeof capture> | null} manualInput */
  async function render(ticket, manualInput = null) {
    const start = facts();
    const manual = manualInput !== null;
    debug("preview: paint requested", start.format, start.hasSession);
    if (start.disposed) return;
    // A manual request already cleared the debounce when it captured its input.
    if (!manual) clearDebounce();
    // Every preview is compiled from the source in this tab. Results remain
    // in the frame only for the active view or an explicit user export.
    if (!start.paintsTheFrame) {
      if (!manual) refreshFrame();
      return;
    }
    const captured = manualInput ?? capture(start);
    const source = captured.tree;
    const { format, htmlPreview, markdownPdf, main: capturedMain,
      navigation: capturedNavigation, source: capturedSource, projectDigest: capturedProjectDigest } = captured;
    const guard = { ticket, capturedNavigation, capturedSource, capturedMain,
      strictSource: !manual && captured.strictSource };
    const viewGuard = { ...guard, strictSource: false };
    const preferences = manual ? JSON.stringify(captured.buildPreferences) : "";
    /** @param {PreviewFacts} at */
    const manualViewCurrent = (at) => !at.disposed && at.paintsTheFrame
      && capturedNavigation === at.navigation && at.localExecution === captured.localExecution
      && JSON.stringify(at.buildPreferences) === preferences
      && (format !== "latex" || htmlPreview === (at.latexOutput === "html"))
      && (format !== "typst" || htmlPreview === (at.typstOutput === "html"));
    const abandoned = () => (manual && !manualViewCurrent(facts())) || coordinator.superseded(guard);
    /** @param {PreviewFacts} at */
    const viewCurrent = (at) => !at.disposed && at.paintsTheFrame
      && (!manual || manualViewCurrent(at))
      && (format !== "latex" || at.buildPreferences.engine === captured.buildPreferences.engine);
    /** @param {PreviewFacts} at */
    const viewCanPublish = (at) => viewCurrent(at) && !coordinator.superseded(viewGuard);
    // An edit may overtake a manual build while its snapshot still compiles.
    /** @param {PreviewFacts} [at] */
    const staleManual = (at) => {
      if (!manual) return false;
      at ??= facts();
      return capturedSource !== at.source || !manualViewCurrent(at);
    };
    if (manual && abandoned()) return;
    let identity = "";
    debug("preview: tree", source.main, format, Object.keys(source.texts || {}).length);
    // The collaboration session exists before its first document state arrives.
    // Rendering that placeholder used to call the renderer registry with an
    // empty format and permanently consume the initial paint.
    if (!source.main || !format) return;
    // A known main path distinguishes an intentionally empty document from
    // the pre-hydration placeholder above. Never leave the previous document
    // or its downloadable artifact on screen after select-all/delete.
    if (!String(source.texts?.[source.main] ?? "").trim()) {
      if (!viewCanPublish(facts()) || staleManual() || patchedSource > capturedSource || !coordinator.commit(ticket)) return;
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
    const paged = (renderers.producesPdf(format) && !htmlPreview) || markdownPdf;
    const slow = format === "latex";
    // A render on this computer runs the document's code, which can take a
    // minute, and gives no sign of its own: it says it is running whatever
    // the output, the way a paged compile does. Quarto and Typst never render
    // there from here: their code runs only on an explicit Run.
    const explicitRun = format === "quarto" || format === "typst";
    const announced = paged || htmlPreview
      || (!explicitRun && captured.localExecution && captured.buildPreferences?.backend === "local");
    // Compiling while typing: a result for older text is still worth showing.
    const continuousHtml = htmlPreview && format === "latex" && Boolean(captured.latexContinuous);
    let beganStatus = false;
    const restoreProse = () => {
      const at = facts();
      if (!prose || patchedSource < 0 || at.disposed || !at.paintsTheFrame
          || capturedNavigation !== at.navigation || capturedSource !== at.source
          || capturedMain !== prose.tree.main || capturedMain !== tree().main || prose.key !== proseKey(at)) return false;
      framePreview.publish(prose.page, null, prose.identity);
      patchedSource = -1;
      onRendered(prose.identity, prose.projectDigest);
      return true;
    };
    try {
      // Compiling by hand forces a new build, including when a page is cached.
      /** @param {string} id */
      const keyOf = captured.keyOf;
      // Keep the two LaTeX views independently so a PDF build cannot evict the HTML preview.
      const slot = captured.slot;
      const held = finished.get(slot);
      /** @type {string | undefined} */
      let early;
      if (held && !manual) {
        // The identity depends on the texts, their digests and the main path,
        // not on the bytes of any figure, so taking it before the figures are
        // gathered gives the value the compile would have taken.
        early = await snapshotDigest(source);
        if (abandoned() || facts().disposed) return;
        if (keyOf(early) === held.key) {
          // Unchanged since it was drawn: no spinner, no compile, no fetch.
          if (!viewCanPublish(facts()) || patchedSource > capturedSource || !coordinator.commit(ticket)) return;
          if (format === "latex" && htmlPreview && held.page.kind === "html") {
            prose = { key: proseKey(start), tree: proseTree(source), page: held.page, identity: early, projectDigest: capturedProjectDigest };
            patchedSource = -1;
          }
          if (held.latex) status.recordLatex(held.latex);
          else status.recordLog(held.log);
          status.recordSteps?.(held.steps);
          status.clearDocx();
          show(held, { identity: early, capturedProjectDigest, capturedSource, main: source.main });
          return;
        }
      }
      // An empty pane gets the last page this file drew rather than nothing
      // while the new one compiles. The stored page is not awaited here, so a
      // fast render is never delayed by it.
      if (!facts().everPainted && !staleManual() && !(format === "latex" && !htmlPreview && captured.buildPreferences.engine === "texyon")) {
        if (held) framePreview.publish(fresh(held.page));
        else {
          void lastPage(source.main).then((record) => {
            const at = facts();
            if (!record || at.everPainted || !viewCanPublish(at) || staleManual(at)) return;
            // The table travels with the page it was read from, so the page
            // stored under an older source still carries that source's table.
            const stored = "refs" in record ? { refs: tableFromEntries(record.refs) } : {};
            const page = record.kind === "pdf"
              ? { kind: /** @type {const} */ ("pdf"), sha: record.identity, bytes: new Uint8Array(record.bytes).slice(), ...(Array.isArray(record.aux) ? { aux: record.aux } : {}), ...stored }
              : { kind: /** @type {const} */ ("html"), html: record.html, ...(Array.isArray(record.sources) ? { sources: record.sources } : {}), ...stored };
            framePreview.publish(page);
            const table = tableOf(page);
            if (table) onRefs(table, { main: source.main, identity: record.identity });
          }, () => {});
        }
      }
      // A LaTeX compile takes seconds rather than milliseconds, so the pane
      // says one is running. The last page that compiled stays up under it:
      // an author who is typing has something to look at, which is the whole
      // difference between this and a pane that blanks for four seconds.
      // The spinner starts before the figures are fetched, because fetching
      // them is part of the wait.
      if (announced) {
        status.begin({ clearFailure: !facts().everPainted });
        beganStatus = true;
      }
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
        if (abandoned()) return;
        // A figure whose blob is unavailable draws as a placeholder below,
        // for every format: no render is blocked on a missing figure.
        // Authored figure URLs and cached Quarto output assets are both part
        // of this render. Keep both inventories when the figure collector
        // returns its authenticated blob URLs.
        attachRenderFigures(source, held);
        figures = held.references ?? [];
      }
      // Every figure the document names resolves to something: a project
      // file, a figure of the last run, or a placeholder. Never a hole.
      const parsers = figureSyntaxReady(source);
      if (parsers) {
        await parsers;
        if (abandoned()) return;
      }
      const { missing: missingFigures } = fillFigures(source, {
        references: referencedFigures(source),
        resultsFiles: captured.runResults?.files ?? null,
      });
      // The live flow page names run figures by reference, as project
      // figures, so its HTML does not carry their bytes on every keystroke.
      if (!paged && format !== "typst" && format !== "latex") figures = [...figures, ...await referenceFigures(source)];
      if (abandoned()) return;
      // Keep a transient source identity for diagnostics and race checks. It
      // is never sent to the server as a rendering name; shared results are a
      // separate upload of a local run's output, which this person can turn off.
      // The figures only add `assets` and `urls`, which the digest does not
      // read, so a digest taken above is still this tree's identity.
      identity = early ?? await snapshotDigest(source);
      debug("preview: rendering", format, identity);
      if (manual ? abandoned() : facts().disposed) return;
      let rendered;
      const title = await heading(source);
      if (manual ? abandoned() : facts().disposed) return;
      /** @type {{ manual?: boolean, format?: string, warmLatexml?: boolean }} */
      const options = { ...(manual ? { manual: true } : {}) };
      if (htmlPreview) options.format = "html";
      if (htmlPreview && format === "latex" && !manual) options.warmLatexml = true;
      // Run code is a switch that is off whenever a document opens and is
      // never stored. While it is off, a format set to this computer is
      // drawn by this browser's own renderer, and a document never runs on
      // this computer without consent. Quarto and Typst have no switch: they
      // are always drawn here as a draft, and their code runs only when Run
      // is pressed.
      const build = !explicitRun && captured.localExecution ? captured.buildPreferences : { ...captured.buildPreferences, backend: "browser" };
      const liveTexyon = !manual && !htmlPreview && format === "latex"
        && build.engine === "texyon" && build.backend === "browser";
      const liveCurrent = () => {
        const at = facts();
        return !at.disposed && capturedNavigation === at.navigation
          && capturedSource === at.source && capturedMain === tree().main
          && at.paintsTheFrame && at.latexOutput !== "html"
          && at.buildPreferences.engine === "texyon"
          && at.localExecution === captured.localExecution;
      };
      /** @type {import("../latex/texyon.js").TexyonPreview | undefined} */
      const texyonPreview = liveTexyon ? {
        viewport: [Math.max(0, (captured.viewerPage || 1) - 1), Math.max(0, captured.viewerPage || 1)],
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
      rendered = await renderers.render(source, title, { ...options, ...(texyonPreview ? { texyonPreview } : {}), buildPreferences: build, project: slug,
        canExecute: () => {
          const at = facts();
          const live = tree();
          return at.localExecution && at.buildPreferences.backend === "local" && !at.disposed
            && Boolean(at.buildsHere && at.mayEdit && !at.suggestOnly && at.desktop)
            && capturedNavigation === at.navigation && capturedMain === live.main
            && Boolean(source.main && source.main in live.texts)
            && (!manual || manualViewCurrent(at));
        },
      });
      debug("preview: result", Boolean(rendered?.pdf), rendered?.ok, rendered?.failure?.message || "");
      if (manual ? abandoned() : facts().disposed) return;
      // The compile queue merges jobs: this render may have been replaced by
      // another caller's (an agent's compile), and the result then describes
      // that tree. It is neither shown nor kept; the preview asks again.
      if (rendered?.compiledTree && rendered.compiledTree !== source) {
        if (staleManual()) return;
        debug("preview: result is for another tree, rendering again");
        repaint();
        return;
      }
      const recordOutput = () => {
        if (format === "latex" && !htmlPreview) status.recordLatex(rendered);
        else status.recordLog(rendered?.log || "");
        status.recordSteps?.(rendered?.steps);
      };
      const { html, pdf, artifact, artifactKind, synctex, diagnostics: said, log, sources, aux } = rendered;
      // Quarto and Typst figures can come from the author's Run directory, so
      // the editor's file warning is replaced by one that says which it is.
      const figureWarnings = (format === "quarto" || format === "typst")
        ? missingFigures.map((figure) => ({
          severity: "warning",
          message: captured.runDirectoryHas.includes(figure.path)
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
      let publicationSource = capturedSource;
      const at = facts();
      if (!viewCanPublish(at)) return;
      if ((manual || guard.strictSource) && capturedSource !== at.source) {
        // A bookkeeping commit can advance the generation without changing
        // LaTeX input. The digest verifies only the generation it read.
        if (format !== "latex") return;
        const liveSource = at.source;
        const verified = await snapshotDigest(tree());
        const current = facts();
        if (identity !== verified || liveSource !== current.source || !viewCanPublish(current)) return;
        publicationSource = liveSource;
      }
      if (liveTexyon && !liveCurrent()) return;
      if (patchedSource > publicationSource || !coordinator.commit(ticket)) return;
      recordOutput();
      if (rendered.ok !== false && rendered.texyonPages?.length) {
        onsynctex(null);
        status.clearDocx();
        status.succeeded();
        framePreview.publish({ kind: "texyon", pages: rendered.texyonPages, sha: identity }, publicationSource);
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
          source: publicationSource,
          navigation: capturedNavigation,
        });
      } else if (artifactKind !== "docx") status.clearDocx();
      // A sanitized peer draft is display-only. Publish without an export
      // identity, project figures, navigation metadata or a reusable copy.
      if (rendered.shared && typeof html === "string") {
        prose = null;
        patchedSource = -1;
        onsynctex(null);
        status.succeeded();
        framePreview.publish({ kind: "html", html }, publicationSource);
        onRendered(identity, capturedProjectDigest);
        onRefs(emptyRefs(), { main: source.main, identity });
        if (publicationSource === facts().source) diagnostics.rendered({ page: Boolean(html), diagnostics: contextual });
        return;
      }
      // A render carries `html` or `pdf`, and the reader posts whichever it
      // has. The page is what the document says now, so every error said
      // about an earlier state of it is cleared at once, and the warnings that
      // came with it are painted on the same slow schedule the errors are, so
      // that a font name half typed does not flash a badge on every
      // keystroke.
      if ((pdf || typeof html === "string") && !(format === "latex" && htmlPreview && rendered.ok === false && patchedSource >= 0)) {
        const buffer = pdf?.buffer ? pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) : pdf;
        const page = pdf
          ? { kind: /** @type {const} */ ("pdf"), sha: identity, bytes: new Uint8Array(buffer.slice(0)), ...(Array.isArray(aux) ? { aux } : {}) }
          : { kind: /** @type {const} */ ("html"), html, ...(Array.isArray(sources) ? { sources } : {}), ...(figures.length ? { figures } : {}) };
        // Read now, against the texts this render compiled from. A page is
        // kept for a later visit, when those texts may no longer be the source.
        Object.assign(page, { refs: readTable(page, { format, texts: source.texts }) });
        const done = {
          key: keyOf(identity),
          page,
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
        show(done, { identity, capturedProjectDigest, capturedSource: publicationSource, main: source.main });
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
            if (!at.disposed && (!manual || (manualViewCurrent(at) && capturedMain === tree().main)) && coordinator.isCommitted(ticket)
                && capturedNavigation === at.navigation && publicationSource === at.source) {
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
      if (publicationSource !== facts().source) return;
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
        if (page && coordinator.isCommitted(ticket) && viewCurrent(at) && capturedNavigation === at.navigation
            && capturedMain === tree().main && publicationSource === at.source) {
          send({ type: "preview", html: page });
        }
      }
    } catch (error) {
      if (error?.name === "AbortError" || error?.name === "Canceled") return;
      // Not a document that did not compile: a renderer that could not be
      // fetched, which is this page's problem rather than the author's.
      const at = facts();
      const sourceCurrent = !(paged || slow) || continuousHtml || capturedSource === at.source;
      if (viewCanPublish(at) && sourceCurrent && !staleManual(at) && error.name !== "Superseded") {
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
      // A frame claim may supersede this render, but the coordinator waits
      // for its cleanup before starting another render.
      if (beganStatus) status.finish();
    }
  }
  render.requestManual = () => {
    const at = facts();
    if (at.disposed || !at.paintsTheFrame) return;
    const captured = capture(at);
    clearDebounce();
    return coordinator.requestManual((ticket) => render(ticket, captured));
  };
  render.patchProse = () => {
    const at = facts();
    if (!prose || at.disposed || !at.paintsTheFrame || at.format !== "latex" || at.latexOutput !== "html" || coordinator.manualQueued || prose.key !== proseKey(at)) return false;
    const html = patchLatexProse(prose.tree, proseTree(tree()), prose.page.html, prose.page.sources);
    if (html === null) return false;
    onRendered("", "");
    patchedSource = at.source;
    framePreview.publish({ ...prose.page, html }, at.source);
    return true;
  };
  return render;
}
