// The preview controller, driven through its public interface. The renderers,
// the LaTeX engine, the frame and the access facts are fakes: the render
// itself is the real one, so a render that is overtaken is seen to be dropped
// by the code that drops it. Renders can be held open, so that a check decides
// when one finishes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRunes } from "../helpers/runes.mjs";

const { createPreviewController } = await loadRunes(new URL("../../src/lib/reader/preview-controller.svelte.js", import.meta.url));

const TEXTS = {
  "a.md": "# A\n",
  "b.md": "# B\n",
  "c.tex": "\\documentclass{article}\n",
  "t.typ": "= T\n",
  "p.qmd": "# P\n",
};

// Lets every pending continuation run. Nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));

const htmlSent = (log) => log.sent.filter((message) => message.type === "preview" && message.html !== undefined).map((message) => message.html);

function setup({ hold = false, warm = async () => {}, ...options } = {}) {
  // The access facts. The controller reads them through a function, so each
  // check changes them here and then makes a signal move where it needs to.
  const w = {
    texts: { ...TEXTS },
    openFile: "a.md",
    mayEdit: true,
    suggestOnly: false,
    editing: false,
    buildsHere: false,
    desktop: false,
    session: { id: "session" },
    userId: "anonymous",
    disposed: false,
    digest: "",
    results: null,
    directory: "",
    directoryHas: null,
    readerOwner: {},
  };
  const log = { sent: [], sources: [], navigations: 0, latexConfigured: [] };
  const calls = { render: [], cancel: [] };
  // While `hold.on` is set, a render waits until a check releases it.
  const gate = { on: hold, waiting: [] };

  const renderers = {
    previewFormatOf: (path) => ({ md: "markdown", qmd: "quarto", typ: "typst", tex: "latex" })[String(path || "").split(".").pop()] || "",
    outputKind: (format) => (format === "latex" || format === "typst" ? "pdf" : format ? "html" : ""),
    producesPdf: (format) => format === "latex" || format === "typst",
    compilerAvailable: () => true,
    latexHtmlLastSeconds: () => null,
    snapshotDigest: async (tree) => `digest ${tree.main} ${tree.texts?.[tree.main] ?? ""}`,
    render: (tree, _title, options) => {
      calls.render.push({ main: tree.main, options });
      const result = { html: `<p>${tree.main}</p>`, diagnostics: [] };
      if (!gate.on) return Promise.resolve(result);
      return new Promise((resolve) => gate.waiting.push(() => resolve(result)));
    },
    cancelPreview: (options) => { calls.cancel.push(options); },
    warm,
    failurePage: async () => null,
  };

  const latex = {
    status: () => ({ phase: "idle", message: "" }),
    subscribe: () => () => {},
    debounce: () => 0,
    cancel: () => {},
    cancelPreview: () => {},
    configure: (options) => log.latexConfigured.push(options),
    setPreviewOutput: () => {},
  };

  const frame = {
    docsOrigin: () => "https://docs.example",
    setSource: (source) => log.sources.push(source),
    send: (message) => log.sent.push(message),
    onNavigate: () => { log.navigations += 1; },
    onPublished: () => {},
    onDelivered: () => {},
    viewerPage: () => 1,
  };

  const painter = { typed() {}, rendered() {} };

  const controller = createPreviewController({
    slug: "doc",
    origin: "https://app.example",
    access: () => ({
      disposed: w.disposed,
      mayEdit: w.mayEdit,
      suggestOnly: w.suggestOnly,
      editing: w.editing,
      buildsHere: w.buildsHere,
      desktop: w.desktop,
      session: w.session,
      userId: w.userId,
    }),
    project: {
      live: () => ({ texts: w.texts }),
      digest: () => w.digest,
      open: () => ({ textPath: w.openFile, hasFile: Boolean(w.openFile) }),
      lockedPath: () => "",
      skip: () => false,
    },
    run: () => ({ results: w.results, directory: w.directory, directoryHas: w.directoryHas }),
    frame,
    painter,
    gather: async () => ({ held: { assets: {}, urls: {}, references: [] }, missing: [] }),
    heading: async () => "",
    readerOwner: w.readerOwner,
    renderers,
    latex,
    checkPdf: async () => [],
    parseSynctex: async () => null,
    tick: () => Promise.resolve(),
    ...options,
  });

  return { controller, w, log, calls, release: gate, renderers, latex, frame };
}

test("a burst of refresh() calls coalesces into one follow-up render", async () => {
  const { controller, w, calls, release } = setup({ hold: true });
  controller.target.update();
  await flush();
  assert.equal(calls.render.length, 1, "the first file is drawn once it is known");

  // The text moves on, or the finished page would be shown again uncompiled.
  w.texts = { ...w.texts, "a.md": "# A, edited\n" };
  controller.refresh();
  controller.refresh();
  controller.refresh();
  await flush();
  assert.equal(calls.render.length, 1, "refreshes wait behind the render in flight");

  release.waiting.shift()();
  await flush();
  assert.equal(calls.render.length, 2, "the whole burst becomes one follow-up render");

  release.waiting.shift()();
  await flush();
  assert.equal(calls.render.length, 2, "and nothing more is queued");
});

test("a render that finishes after navigation never reaches the frame", async () => {
  const { controller, w, log, release } = setup({ hold: true });
  controller.target.update();
  await flush();
  controller.navigate();
  controller.frame.markReady();

  // The open file changes: the preview now draws another file.
  w.openFile = "b.md";
  controller.target.update();
  await flush();

  // The render for the first file finishes now, and is dropped.
  release.waiting.shift()();
  await flush();
  assert.deepEqual(htmlSent(log), [], "the stale page never reaches the frame");

  // The render for the second file is the one that lands.
  release.waiting.shift()();
  await flush();
  assert.deepEqual(htmlSent(log), ["<p>b.md</p>"]);
});

test("restart() cancels the running compile and draws again", async () => {
  const { controller, log, calls, release } = setup({ hold: true });
  controller.target.update();
  await flush();
  controller.navigate();
  controller.frame.markReady();

  controller.restart();
  assert.deepEqual(calls.cancel.at(-1), { keepWarm: true }, "the compile in flight is cancelled");
  await flush();
  assert.equal(calls.render.length, 1, "the redraw waits for the cancelled render to finish");

  // The cancelled render finishes and is dropped; the redraw then starts.
  release.waiting.shift()();
  await flush();
  assert.equal(calls.render.length, 2, "then the redraw starts");

  release.waiting.shift()();
  await flush();
  assert.deepEqual(htmlSent(log), ["<p>a.md</p>"]);
});

test("a LaTeX output change drops the frame and the render in flight", async () => {
  const { controller, w, calls } = setup();
  w.openFile = "c.tex";
  controller.target.update();
  await flush();
  assert.equal(controller.format, "latex");

  controller.frame.publish({ kind: "html", html: "<p>old</p>" });
  assert.ok(controller.frame.preview(), "a page is held by the frame");

  await controller.setOutput("latex", "pdf");
  assert.equal(controller.latexOutput, "pdf");
  assert.equal(controller.buildPreferences.output, "pdf");
  assert.equal(controller.frame.preview(), null, "LaTeX clears the frame");
  assert.ok(calls.cancel.some((options) => options?.keepWarm === true), "the render in flight is cancelled");
});

test("a Typst output change keeps the frame it has", async () => {
  const { controller, w } = setup();
  w.openFile = "t.typ";
  controller.target.update();
  await flush();
  assert.equal(controller.format, "typst");

  controller.frame.publish({ kind: "html", html: "<p>held</p>" });
  const held = controller.frame.preview();
  assert.ok(held);

  await controller.setOutput("typst", "pdf");
  assert.equal(controller.typstOutput, "pdf");
  assert.equal(controller.frame.preview(), held, "Typst does not clear the frame");
});

test("a Markdown PDF output change clears the frame before it draws", async () => {
  const { controller, w } = setup();
  w.openFile = "a.md";
  controller.target.update();
  await flush();

  let clears = 0;
  const { clear } = controller.frame;
  controller.frame.clear = () => { clears += 1; clear(); };
  await controller.setOutput("markdown", "pdf");
  assert.equal(controller.markdownOutput, "pdf");
  assert.equal(clears, 1, "Markdown clears the frame");
});

test("a Markdown PDF is refused where it is not offered", async () => {
  const { controller, w, calls } = setup();
  // A Quarto document outside the desktop app has no PDF of its own.
  w.openFile = "p.qmd";
  w.buildsHere = false;
  controller.target.update();
  await flush();
  assert.equal(controller.format, "quarto");
  assert.equal(controller.pdfOffered, false);

  controller.frame.publish({ kind: "html", html: "<p>held</p>" });
  const held = controller.frame.preview();
  const preferences = controller.buildPreferences;
  const cancels = calls.cancel.length;

  await controller.setOutput("markdown", "pdf");
  assert.equal(controller.buildPreferences, preferences, "the preference is not written");
  assert.equal(calls.cancel.length, cancels, "nothing is cancelled");
  assert.equal(controller.frame.preview(), held, "the frame is kept");
  assert.equal(controller.markdownOutput, "html");
});

test("toggleLocalExecution starts off, turns on and off, and redraws each time", async () => {
  const { controller, w, calls } = setup();
  w.openFile = "a.md";
  controller.target.update();
  await flush();
  assert.equal(controller.localExecution, false, "run code is off when a document opens");
  const first = calls.render.length;

  controller.toggleLocalExecution();
  await flush();
  assert.equal(controller.localExecution, true);
  assert.equal(calls.render.length, first + 1, "turning it on draws the pane again");

  controller.toggleLocalExecution();
  await flush();
  assert.equal(controller.localExecution, false);
  assert.equal(calls.render.length, first + 2, "turning it off draws the pane again");
});

test("a shown Quarto run page holds through refresh(), and a draft does not replace it", async () => {
  const { controller, w, calls } = setup();
  w.openFile = "p.qmd";
  w.buildsHere = true;
  w.desktop = true;
  controller.target.update();
  await flush();
  controller.choose({ selection: "automatic", backend: "local", format: "quarto" });
  await flush();
  assert.equal(controller.localOffered, true);

  controller.runPage.record("p.qmd", controller.generation, { html: "<p>run</p>" }, { quarto: true });
  controller.setSource("run");
  assert.equal(controller.showsRunOutput, true, "the run page is on screen");

  const before = calls.render.length;
  await controller.refresh();
  await controller.compileNow();
  await flush();
  assert.equal(calls.render.length, before, "no draft is rendered over the run page");
  assert.equal(controller.showsRunOutput, true);
});

test("localOffered needs an editor who is not only suggesting, on this computer, with backend local", async () => {
  const { controller, w } = setup();
  w.openFile = "p.qmd";
  controller.target.update();
  await flush();
  const local = { selection: "automatic", backend: "local", format: "quarto" };

  // Each change is followed by a choice, which is the signal the offer reads.
  w.buildsHere = true;
  w.desktop = true;
  controller.choose(local);
  assert.equal(controller.localOffered, true, "an editor, on this computer, backend local");

  w.suggestOnly = true;
  controller.choose(local);
  assert.equal(controller.localOffered, false, "not while only suggesting");

  w.suggestOnly = false;
  w.mayEdit = false;
  controller.choose(local);
  assert.equal(controller.localOffered, false, "not for a reader");

  w.mayEdit = true;
  w.buildsHere = false;
  controller.choose(local);
  assert.equal(controller.localOffered, false, "not when the document renders elsewhere");

  w.buildsHere = true;
  controller.choose({ ...local, backend: "browser" });
  assert.equal(controller.localOffered, false, "not with the browser backend");

  controller.choose(local);
  assert.equal(controller.localOffered, true);
});

test("an edit after dispose does not paint", async () => {
  const { controller, w, calls } = setup();
  w.openFile = "a.md";
  controller.target.update();
  await flush();
  const before = calls.render.length;

  // The page is gone: Reader sets its disposed flag before it disposes.
  w.disposed = true;
  controller.dispose();
  controller.sourceChanged();
  controller.refresh();
  controller.compileNow();
  await flush();
  assert.equal(calls.render.length, before, "nothing is rendered after dispose");
});

test("an edit asks for the target again only once typing pauses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { controller, w } = setup();
  controller.target.update();
  w.openFile = "b.md";
  controller.scheduleTarget();
  t.mock.timers.tick(400);
  controller.scheduleTarget();
  t.mock.timers.tick(400);
  assert.equal(controller.path, "a.md", "typing holds the target where it is");
  t.mock.timers.tick(100);
  assert.equal(controller.path, "b.md");
});

test("the last run can be shown again only for its own file and output", async () => {
  const { controller, w } = setup();
  w.openFile = "p.qmd";
  controller.target.update();
  await flush();
  assert.equal(controller.showLastRun(), false, "nothing has run yet");
  controller.runPage.record("p.qmd", controller.generation, { html: "<p>run</p>" }, { quarto: true });
  assert.equal(controller.showLastRun(), true);
  assert.equal(controller.frame.preview().html, "<p>run</p>");
  w.openFile = "a.md";
  controller.target.update();
  await flush();
  assert.equal(controller.showLastRun(), false, "another file has no run to show");
});

test("a finished page is kept for the next visit", async () => {
  const kept = [];
  const { controller } = setup({ rememberPage: (path, page) => kept.push([path, page.html]) });
  controller.target.update();
  await flush();
  assert.deepEqual(kept, [["a.md", "<p>a.md</p>"]]);
});

test("an edit makes older renders stale and repaints, and an empty preview waits again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { controller, w, calls } = setup();
  controller.target.update();
  await flush();
  controller.painted.reset({ empty: true });
  const { generation } = controller;
  w.texts = { ...w.texts, "a.md": "# A, edited\n" };
  controller.sourceChanged();
  assert.equal(controller.generation, generation + 1);
  assert.equal(controller.painted.state.empty, false);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls.render.length, 2, "the edited text is drawn");
});

test("a reader without a session gets one LaTeX configuration across refreshes", async () => {
  const { controller, w, log } = setup();
  w.session = null;
  w.openFile = "c.tex";
  controller.target.update();
  await flush();
  assert.equal(log.latexConfigured.length, 1, "the engine is configured without a session");
  controller.configureLatex("latex", w.readerOwner);
  controller.target.update();
  assert.equal(log.latexConfigured.length, 1);
});

test("engineLoading names Typst until a worker has its module, and not on a local build", async () => {
  let settle;
  const { controller, w } = setup({ warm: () => new Promise((resolve) => { settle = resolve; }) });
  w.openFile = "t.typ";
  controller.target.update();
  await flush();
  assert.equal(controller.engineLoading, "typst");
  settle();
  await flush();
  assert.equal(controller.engineLoading, "");

  // A local build never loads the browser engine, so the line stays off.
  let settleLocal;
  const local = setup({ warm: () => new Promise((resolve) => { settleLocal = resolve; }) });
  local.w.openFile = "t.typ";
  local.w.buildsHere = true;
  local.w.desktop = true;
  local.controller.target.update();
  await flush();
  assert.equal(local.controller.engineLoading, "typst");
  local.controller.choose({ selection: "automatic", backend: "local", format: "typst" });
  assert.equal(local.controller.buildPreferences.backend, "local");
  assert.equal(local.controller.engineLoading, "", "a local build reports no engine");
  settleLocal();
});

test("a Markdown PDF render in progress is abandoned by an output or file change, not by an edit", async () => {
  const { controller, w, renderers } = setup();
  const starts = [];
  const pdfSignals = [];
  renderers.render = (tree, _title, options) => {
    starts.push(options.buildPreferences?.output);
    if (options.buildPreferences?.output !== "pdf") return Promise.resolve({ html: `<p>${tree.main}</p>`, diagnostics: [] });
    // As the real render does, this rejects with an AbortError when its signal fires.
    const signal = options.signal;
    pdfSignals.push(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  };
  w.openFile = "a.md";
  controller.target.update();
  await flush();
  await controller.setOutput("markdown", "pdf");
  await flush();
  assert.equal(pdfSignals.length, 1, "the Markdown PDF render is in progress");
  assert.equal(pdfSignals[0].aborted, false);

  // An edit leaves the render alone.
  w.texts = { ...w.texts, "a.md": "# A, edited\n" };
  controller.refresh();
  await flush();
  assert.equal(pdfSignals[0].aborted, false, "an edit does not abort the render");

  // Going back to HTML abandons it, and the HTML render starts without waiting for it.
  await controller.setOutput("markdown", "html");
  await flush();
  assert.equal(pdfSignals[0].aborted, true, "the output change aborts the render");
  assert.equal(starts.at(-1), "html", "the next render starts at once");

  // Back to PDF, then moving to another file abandons the new render.
  await controller.setOutput("markdown", "pdf");
  await flush();
  assert.equal(pdfSignals.length, 2);
  assert.equal(pdfSignals[1].aborted, false);
  w.openFile = "b.md";
  controller.target.update();
  await flush();
  assert.equal(pdfSignals[1].aborted, true, "moving to another file aborts the render");
});
