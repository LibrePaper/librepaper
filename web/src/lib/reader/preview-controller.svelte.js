// The preview half of the reader: which file the preview draws, in which
// output, with which engine, and when it is painted.
//
// Reader.svelte used to wire about ten preview modules together itself, and
// the answers they need ("what is true now") were free variables in the
// component. This module owns those pieces and their state, and Reader is its
// client. The modules it composes stay as they are; this is the one place
// that knows how they fit.
//
// Nothing here calls `access()` or any other callback while it is being
// built. Every one is read later, when something asks: that is what lets the
// order of construction below stand without a page around it.

import { tick as svelteTick, untrack } from "svelte";
import * as defaultRenderers from "../renderers.js";
import * as defaultLatex from "../latex.js";
import { checkPdf as defaultCheckPdf } from "../pdfcheck/client.js";
import { parse as defaultParseSynctex } from "../synctex.js";
import { diagnosticContext } from "../assistant-review.js";
import { m } from "../paraglide/messages.js";
import {
  readAccessibilityCheck,
  readLiveCompile,
  readQuartoPreviewSource,
  update as updateBuildPreferences,
} from "../build-preferences.js";
import { createPainted } from "./painted.svelte.js";
import { createPreviewTarget } from "./preview-target.svelte.js";
import { createRenderStatus } from "./render-status.svelte.js";
import { createBuildSettings } from "./build-settings.svelte.js";
import { createRunPreview } from "./run-preview.svelte.js";
import { createRenderCoordinator } from "./render-coordinator.js";
import { createSourceSchedule, latexTypingInterval } from "./source-schedule.js";
import { createFramePreview } from "./frame-preview.js";
import { createPreviewRenderer } from "./preview-render.js";
import { createSteadyBusy } from "./steady-busy.js";
import { flushAll } from "./preview-cache.js";

// A delivered PDF the viewer has not confirmed within this long is shown
// anyway. The confirmation is what keeps the frame out of sight, and a
// viewer that never sends it must not leave the pane waiting for ever.
const DRAWN_GRACE_MS = 4000;

function debugLog(...parts) {
  try {
    if (localStorage.getItem("librepaper-latex-debug")) console.debug(...parts);
  } catch { /* diagnostics are optional */ }
}

/**
 * @param {{
 *   slug: string,
 *   origin: string,
 *   access: () => { disposed: boolean, mayEdit: boolean, suggestOnly: boolean, editing: boolean, buildsHere: boolean, desktop: boolean, session: any, userId: string },
 *   project: {
 *     live: () => import("./preview-render.js").PreviewTree,
 *     digest: () => string,
 *     open: () => { textPath: string, hasFile: boolean },
 *     lockedPath: () => string,
 *     skip: () => boolean,
 *   },
 *   run: () => { results: any, directory: string, directoryHas: any },
 *   frame: {
 *     docsOrigin: () => string | null,
 *     setSource: (source: string) => void,
 *     send: (message: any, transfer?: Transferable[]) => void,
 *     onNavigate: () => void,
 *     onPublished: (published: any, sourceGeneration?: number | null) => void,
 *     onDelivered: (payload: any) => void,
 *     viewerPage: () => number,
 *   },
 *   painter: any,
 *   gather: (digests: Record<string, string>, options?: any) => Promise<any>,
 *   heading: (tree: any) => Promise<string>,
 *   lastPage?: (path: string) => Promise<any>,
 *   rememberPage?: (path: string, page: any, identity: string) => void,
 *   onRendered?: (projectDigest: string) => void,
 *   readerOwner: object,
 *   renderers?: typeof defaultRenderers,
 *   latex?: typeof defaultLatex,
 *   checkPdf?: typeof defaultCheckPdf,
 *   parseSynctex?: typeof defaultParseSynctex,
 *   tick?: () => Promise<unknown>,
 * }} options
 */
export function createPreviewController({
  slug,
  origin,
  access,
  project,
  run,
  frame,
  painter,
  gather,
  heading,
  lastPage = async (_path) => null,
  rememberPage = (_path, _page, _identity) => {},
  onRendered = (_projectDigest) => {},
  readerOwner,
  renderers = defaultRenderers,
  latex = defaultLatex,
  checkPdf = defaultCheckPdf,
  parseSynctex = defaultParseSynctex,
  tick = svelteTick,
}) {
  // Whether this document's code runs on this computer. Run code is the
  // consent to do that: it is off whenever a document opens and is never
  // remembered.
  let localExecution = $state(false);
  // The renderer engine being downloaded for the preview, or "". LaTeX
  // reports its own loading phase and is never named here.
  let engineLoading = $state("");
  // The LaTeX compile status: idle, running, or failed, with progress and
  // messages. Used by Diagnostics and the preview's progress line.
  let latexState = $state.raw(latex.status());
  // The progress flag the preview draws, smoothed by steady-busy.js.
  let busy = $state(false);

  // What the frame shows, and what it has shown since it last loaded.
  const painted = createPainted();
  const renderStatus = createRenderStatus();
  const renderState = renderStatus.state;

  // What the preview draws: the file, its format, and the lock. Every callback
  // is lazy, so the things it names may be made further down.
  const target = createPreviewTarget({
    texts: () => project.live().texts,
    formatOf: (path) => renderers.previewFormatOf(path),
    open: () => project.open(),
    lockedPath: () => project.lockedPath(),
    // A link holder reading a file in place of the preview keeps the preview
    // as it was underneath, so going back to it shows the same page at once.
    skip: () => project.skip(),
    painted: () => painted,
    configure: (format) => configureLatex(format, format ? (access().session || readerOwner) : undefined),
    warm: (format, text) => warmEngine(format, text),
    invalidate: () => {
      renderCoordinator.invalidate();
      renderPreview.cancel();
    },
    clearFrame: () => { runPreview.frameCleared(); framePreview.clear(); },
    navigateFrame: () => { if (frame.docsOrigin()) navigate(); },
    cancelDebounce: () => schedule.cancel(),
    resetStatus: () => renderStatus.resetFailure(),
    cleared: () => {
      renderStatus.clearDocx();
      painter.rendered({ page: false, diagnostics: [] });
    },
    paint: () => { void paintPreview(); },
    settle: () => tick(),
    disposed: () => access().disposed,
  });

  // Reads of the preview's state under the names the page has always used.
  const previewPath = $derived(target.state.path);
  const sourceFormat = $derived(target.state.format);
  // Quarto and Typst run their code only on an explicit Run. Typst runs it
  // with Calepin.
  const runsExplicitly = $derived(sourceFormat === "quarto" || sourceFormat === "typst");

  // Build settings own which tool builds each format and what each format is
  // producing. They interrupt a render and repaint through these two effects.
  const buildSettings = createBuildSettings({
    slug,
    origin,
    latex,
    interrupt: () => interrupt(),
    paint: () => void paintPreview(),
  });
  const buildPreferences = $derived(buildSettings.state.preferences);
  const latexOutput = $derived(buildSettings.state.latexOutput);
  const typstOutput = $derived(buildSettings.state.typstOutput);

  // The frame's kind follows the output. The frame is a PDF viewer for the
  // paged outputs and the empty shell otherwise.
  const quartoPdfOffered = $derived(sourceFormat !== "quarto" || Boolean(access().buildsHere));
  const markdownOutput = $derived(quartoPdfOffered && buildPreferences.output === "pdf" ? "pdf" : "html");
  const previewFormat = $derived.by(() =>
    ((sourceFormat === "typst" && typstOutput === "html") ||
      (sourceFormat === "latex" && latexOutput === "html")) ? "html" : sourceFormat,
  );
  const previewOutputKind = $derived.by(() =>
    ["markdown", "quarto"].includes(sourceFormat) && markdownOutput === "pdf"
      ? "pdf"
      : renderers.outputKind(previewFormat),
  );
  const latexHtmlPreview = $derived(sourceFormat === "latex" && latexOutput === "html");
  const pdfOutput = $derived(previewOutputKind === "pdf");
  const framePath = $derived(previewOutputKind === "pdf" ? "pdf" : "raw");

  // How the frame is kept. Its address and its replayable payload are the
  // frame preview's; the controller's part of a navigation is below.
  const framePreview = createFramePreview({
    slug,
    getDocsOrigin: () => frame.docsOrigin(),
    framePath: () => framePath,
    setSource: (source) => frame.setSource(source),
    send: (message, transfer) => frame.send(message, transfer),
    onNavigate: () => {
      painted.navigated();
      renderCoordinator.invalidate();
      renderStatus.clearDocx();
      frame.onNavigate();
    },
    onPublished: (published, sourceGeneration = null) => frame.onPublished(published, sourceGeneration),
    onDelivered: (payload) => {
      painted.delivered();
      frame.onDelivered(payload);
    },
  });

  const schedule = createSourceSchedule({
    editing: () => access().editing,
    format: () => sourceFormat,
    latexDebounce: () => {
      if (sourceFormat !== "latex" || latexOutput !== "html") return latex.debounce();
      return latex.debounce((renderers.latexHtmlLastSeconds() ?? 0) * 1000);
    },
    continuous: () => (sourceFormat === "latex" && previewPreferences.engine === "texyon" && latexOutput === "pdf" && !localExecution),
    continuousInterval: latexHtmlInterval,
    busy: () => sourceFormat === "latex" && latexOutput === "html" && renderCoordinator.running,
    paint: () => paintPreview(),
    retarget: () => target.update(),
  });

  const renderCoordinator = createRenderCoordinator({
    navigation: () => target.navigation,
    source: () => schedule.generation,
    main: () => tree().main,
    // Called rather than passed: the renderer is built further down, and this
    // closure is what lets the coordinator exist before it.
    render: (ticket) => renderPreview(ticket),
    onIdle: () => schedule.finished(),
  });

  const scope = () => buildSettings.scopeFor(access().userId);

  // Where the Run toggle is offered: for every editable document whose format
  // is set to this computer. Not on a server whose host has turned local
  // builds off.
  // The preference is read first so that this derived always depends on a
  // signal, whatever the access facts say.
  const localOffered = $derived(
    buildPreferences.backend === "local" && Boolean(access().mayEdit && !access().suggestOnly && access().buildsHere),
  );

  // Keeps the last explicit Run for replay. The preference starts as a draft
  // and is read from the stored choice when the watch starts.
  const runPreview = createRunPreview({
    preference: "draft",
    schedule,
    coordinator: renderCoordinator,
    target,
    publish: (page, source) => framePreview.publish(page, source),
  });
  const runPreviewOutput = $derived(sourceFormat === "typst" ? typstOutput : markdownOutput);
  const runOutputRequested = $derived(sourceFormat === "quarto" && localOffered && runPreview.prefersOutput);
  const quartoOutputMode = $derived(runPreview.active({
    format: sourceFormat,
    allowed: localOffered,
    path: previewPath,
    output: runPreviewOutput,
  }));

  // What the preview renders with. A stored PDF choice for Quarto previews as
  // HTML where its PDF is not offered, so the render agrees with the frame.
  const previewPreferences = $derived(
    markdownOutput === "html" && buildPreferences.output === "pdf" && ["markdown", "quarto"].includes(sourceFormat)
      ? { ...buildPreferences, output: "html" }
      : buildPreferences,
  );

  const renderPreview = createPreviewRenderer({
    slug,
    coordinator: renderCoordinator,
    status: renderStatus,
    framePreview: {
      publish: (payload, sourceGeneration = null, identity = "") => framePreview.publish(payload, sourceGeneration, identity),
      clear: () => framePreview.clear(),
    },
    diagnostics: painter,
    renderers,
    snapshotDigest: renderers.snapshotDigest,
    diagnosticContext,
    parseSynctex,
    // Read at each render, so ticking the box applies from the next one.
    checkPdf: (bytes, options) => (readAccessibilityCheck(scope()) ? checkPdf(bytes, options) : Promise.resolve([])),
    lastPage,
    rememberPreview: rememberPage,
    onRendered: (_identity, projectDigest) => onRendered(projectDigest),
    onEmpty: () => {
      painted.reset({ empty: true });
      renderStatus.resetFailure();
    },
    // Everything about the page that a render re-reads after each await. A
    // render compares a whole moment against another whole moment, so this is
    // read live every time and never cached.
    facts: () => {
      const a = access();
      const { results, directory, directoryHas } = run();
      return {
        disposed: a.disposed,
        navigation: target.navigation,
        source: schedule.generation,
        everPainted: painted.ever,
        format: sourceFormat,
        hasSession: Boolean(a.session),
        latexOutput,
        typstOutput,
        buildPreferences: previewPreferences,
        localExecution,
        buildsHere: a.buildsHere,
        mayEdit: a.mayEdit,
        suggestOnly: a.suggestOnly,
        desktop: a.desktop,
        runDirectory: directory,
        runResults: results,
        runDirectoryHas: directoryHas,
        latexContinuous: latexHtmlInterval() !== null,
        projectDigest: project.digest(),
        viewerPage: frame.viewerPage(),
      };
    },
    tree: () => tree(),
    gather: (digests, options) => gather(digests, options),
    heading: (value) => heading(value),
    onsynctex: (parsed) => { painted.synctex = parsed; },
    send: (message) => frame.send(message),
    clearDebounce: () => { schedule.cancel(); },
    repaint: () => { void paintPreview(); },
    debug: debugLog,
  });

  // The progress line's flag, held to reading speed.
  const steadyBusy = createSteadyBusy({ onchange: (shown) => { busy = shown; } });

  // The page's answer to "what is the tree now": the live tree with the file
  // the preview shows named as its entry, which is chosen per render.
  function tree() {
    const live = project.live();
    if (!previewPath || !(previewPath in live.texts)) return live;
    return { ...live, main: previewPath };
  }

  // The LaTeX output, and whether it is a typing-time HTML preview.
  function latexHtmlInterval() {
    if (access().disposed || !access().session || sourceFormat !== "latex" || latexOutput !== "html") return null;
    return latexTypingInterval(readLiveCompile(scope(), "latex"), renderers.latexHtmlLastSeconds());
  }

  // The frame's document is replaced: the controller's own part, then the rest
  // the frame's owner resets.
  function navigate(force = false) {
    return framePreview.navigate(force);
  }

  // Painting the preview. In Quarto output mode an edit does not redraw the
  // pane: the draft would replace the real layout. The run's page is put back
  // only if something else is on screen.
  async function paintPreview(manual = false) {
    if (runPreview.hold(quartoOutputMode, previewPath, runPreviewOutput)) return;
    return manual ? renderPreview.requestManual() : renderCoordinator.request();
  }

  function interrupt() {
    framePreview.invalidateExport();
    target.bump();
    renderers.cancelPreview({ keepWarm: true });
    renderPreview.cancel();
  }

  function restart() {
    interrupt();
    return paintPreview();
  }

  // Puts the page of the last explicit Run back in the frame, if this file
  // and output still have one.
  function showLastRun() {
    return runPreview.show(previewPath, runPreviewOutput);
  }

  function warmEngine(format, source = "") {
    const wanted = format;
    if (!["latex", "html", "text"].includes(format)) engineLoading = format;
    void renderers.warm(format, source).then(() => {
      if (engineLoading === wanted) engineLoading = "";
    });
  }

  function configureLatex(format, owner = access().session) {
    return buildSettings.configureLatex(format, owner, access().userId);
  }

  function stopLatex() {
    buildSettings.stopLatex();
  }

  function choose(next) {
    buildSettings.choose(next, sourceFormat);
  }

  // The steps every output change takes to draw the new output from nothing:
  // the render in flight, the frame and its pages, and the failure, then a
  // repaint once the pane has caught up.
  async function redrawOutput() {
    renderers.cancelPreview({ keepWarm: true });
    renderPreview.cancel();
    framePreview.clear();
    painted.reset({ keepSynctex: true });
    renderStatus.resetFailure();
    schedule.cancel();
    await tick();
    if (!access().disposed) void paintPreview();
  }

  async function setLatexOutput(output) {
    const next = output === "html" ? "html" : "pdf";
    if (latexOutput === next) return;
    buildSettings.state.latexOutput = next;
    choose(updateBuildPreferences(scope(), "latex", { output: next }));
    framePreview.invalidateExport();
    target.bump();
    await redrawOutput();
  }

  // Typst keeps its frame: a PDF that finishes after this choice must never
  // replace the HTML one, so the pending deliveries are invalidated and the
  // pane is drawn again.
  async function setTypstOutput(output) {
    const next = output === "html" ? "html" : "pdf";
    if (typstOutput === next) return;
    buildSettings.state.typstOutput = next;
    choose(updateBuildPreferences(scope(), "typst", { output: next }));
    target.bump();
    void paintPreview();
  }

  // Markdown and Quarto share one output choice. A PDF is refused where it is
  // not offered: a Quarto PDF needs the desktop app.
  async function setMarkdownOutput(output) {
    const next = output === "html" ? "html" : "pdf";
    if (next === "pdf" && !quartoPdfOffered) return;
    if (markdownOutput === next) return;
    choose(updateBuildPreferences(scope(), sourceFormat, { output: next }));
    target.bump();
    runPreview.frameCleared();
    await redrawOutput();
  }

  function drawnGrace() {
    if (!pdfOutput || !painted.state.shown || painted.state.drawn) return;
    const timer = setTimeout(() => painted.drawn(), DRAWN_GRACE_MS);
    return () => clearTimeout(timer);
  }

  const compilesHere = $derived(renderers.compilerAvailable(sourceFormat));
  // Nothing can be drawn here, so there is nothing to wait for.
  const noCompiler = $derived(pdfOutput && !painted.state.shown && !renderState.failure && !compilesHere);
  const latexPhase = $derived(latexState.phase);

  // A build that failed and said nothing a diagnostic could carry must still
  // be reported somewhere.
  const buildFailure = $derived(
    sourceFormat === "latex" && !latexHtmlPreview
      ? (latexPhase === "failed" ? latexState.message || m.readerb_build_failed() : "")
      : renderState.failure ? renderState.failureReason || m.readerb_build_failed() : "",
  );

  const compiling = $derived(Boolean(
    (sourceFormat === "latex" && !latexHtmlPreview && ["loading", "compiling", "browser-biber"].includes(latexPhase))
      || renderState.compiling,
  ));

  return {
    get target() { return target; },
    get path() { return previewPath; },
    get format() { return sourceFormat; },
    get navigation() { return target.navigation; },
    get generation() { return schedule.generation; },
    get painted() { return painted; },
    get status() { return renderStatus; },
    get frame() { return framePreview; },
    get runsExplicitly() { return runsExplicitly; },
    get localExecution() { return localExecution; },
    get localOffered() { return localOffered; },
    get buildPreferences() { return buildPreferences; },
    get renderPreferences() { return previewPreferences; },
    get latexOutput() { return latexOutput; },
    get typstOutput() { return typstOutput; },
    get markdownOutput() { return markdownOutput; },
    get runOutput() { return runPreviewOutput; },
    get pdfOffered() { return quartoPdfOffered; },
    get pdfOutput() { return pdfOutput; },
    get framePath() { return framePath; },
    get latexHtml() { return latexHtmlPreview; },
    get compilesHere() { return compilesHere; },
    get noCompiler() { return noCompiler; },
    get compiling() { return compiling; },
    get busy() { return busy; },
    // A build on this computer never loads the browser engine.
    get engineLoading() { return previewPreferences.backend === "local" ? "" : engineLoading; },
    get latexState() { return latexState; },
    get latexPhase() { return latexPhase; },
    get buildFailure() { return buildFailure; },
    get runPage() { return runPreview; },
    get showsRunOutput() { return quartoOutputMode; },
    get runOutputRequested() { return runOutputRequested; },

    tree,
    scope,

    // Automatic repaint. A shown run page holds against it.
    refresh: () => paintPreview(),
    compileNow: () => paintPreview(true),
    interrupt,
    // The only way outside code cancels a render and draws again.
    restart,

    // Replaces setLatexOutput, setTypstOutput and setMarkdownOutput.
    setOutput(kind, output) {
      if (kind === "latex") return setLatexOutput(output);
      if (kind === "typst") return setTypstOutput(output);
      if (kind === "markdown") return setMarkdownOutput(output);
      throw new Error(`unknown output kind: ${kind}`);
    },
    choose,
    setSource(value) {
      runPreview.select(value);
      if (!runOutputRequested || !showLastRun()) void paintPreview();
    },
    showLastRun,
    toggleLocalExecution() {
      localExecution = !localExecution;
      void restart();
    },
    configureLatex,
    stopLatex,
    warm: warmEngine,

    bump: () => schedule.bump(),
    // Any edit can change which file includes which, so the target is worked
    // out again, once typing pauses.
    scheduleTarget: () => schedule.scheduleTarget(),
    resume: () => schedule.resume(),

    // The preview half of a source change. The outline and the Quarto
    // diagnostics are the page's own.
    sourceChanged({ remote = false } = {}) {
      const a = access();
      if (a.disposed) return;
      schedule.bump();
      painted.state.empty = false;
      painter.typed();
      const patched = sourceFormat === "latex" && latexOutput === "html"
        && !remote && a.editing && !globalThis.document?.hidden
        && readLiveCompile(scope(), "latex") && renderPreview.patchProse();
      schedule.changed({ remote, patched });
    },

    cancelCompile: () => renderers.cancelPreview({ keepWarm: true }),
    navigate,
    replay: () => framePreview.replay(),

    // The effects this controller owns, to be called once during component
    // init. Each one reads what it needs and calls a named method above.
    watch() {
      // The stored output choice for the Quarto preview, read as the page
      // starts. Done here rather than in the constructor because it asks the
      // access facts for the user.
      runPreview.select(readQuartoPreviewSource(scope()));

      $effect(() => {
        const format = sourceFormat;
        const user = access().userId;
        untrack(() => buildSettings.follow({ format, user }));
      });
      $effect(() => latex.subscribe((next) => { latexState = next; }));
      $effect(() => drawnGrace());
      $effect(() => {
        void frame.docsOrigin();
        void framePath;
        untrack(() => navigate());
      });
      $effect(() => {
        steadyBusy.set(compiling);
      });
      $effect(() => () => steadyBusy.stop());
    },

    // What Reader's teardown does for the preview, in the same order.
    dispose() {
      void flushAll();
      renderCoordinator.invalidate();
      target.bump();
      renderers.cancelPreview();
      schedule.dispose();
      framePreview.dispose();
      stopLatex();
    },
  };
}
