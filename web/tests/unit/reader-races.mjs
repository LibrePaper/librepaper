// Behavioral race checks for the actual Reader functions. The small VM
// harness loads function bodies from Reader.svelte and supplies only their
// browser/server collaborators, so these checks exercise the shipped guards.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { LoroDoc, LoroText } from "loro-crdt";
import { m } from "../../src/lib/paraglide/messages.js";
import { diagnosticContext } from "../../src/lib/assistant-review.js";
import { createReaderBoot } from "../../src/lib/reader/boot.js";
import { createPendingChat } from "../../src/lib/reader/chat.js";
import { createReaderCollaboration } from "../../src/lib/reader/collaboration.js";
import { createProjectSession } from "../../src/lib/project-session.js";
import { createPreviewRenderer } from "../../src/lib/reader/preview-render.js";
import { createRenderCoordinator } from "../../src/lib/reader/render-coordinator.js";
import { createSourceSchedule } from "../../src/lib/reader/source-schedule.js";
import { loadRunes } from "../helpers/runes.mjs";
import { listChanges, trackedSplice } from "../../src/lib/track-changes.js";
import { englishSource } from "../helpers/english-source.mjs";

const { createReviewState } = await loadRunes(new URL("../../src/lib/reader/review-state.svelte.js", import.meta.url));
const { createBuildSettings } = await loadRunes(new URL("../../src/lib/reader/build-settings.svelte.js", import.meta.url));
const { createTimeline } = await loadRunes(new URL("../../src/lib/reader/timeline.svelte.js", import.meta.url));
const { createPainted } = await loadRunes(new URL("../../src/lib/reader/painted.svelte.js", import.meta.url));
const { createPreviewTarget } = await loadRunes(new URL("../../src/lib/reader/preview-target.svelte.js", import.meta.url));

const reader = englishSource(readFileSync(new URL("../../src/components/Reader.svelte", import.meta.url), "utf8"));
const body = (start, end) => {
  const from = reader.indexOf(start);
  assert.notEqual(from, -1, `Reader function not found: ${start}`);
  const to = reader.indexOf(end, from);
  assert.notEqual(to, -1, `Reader function boundary not found: ${end}`);
  return reader.slice(from, to);
};

// Session lifecycle checks use the extracted resource owners directly. The
// fake room/session expose only the contracts Reader needs, which keeps these
// checks focused on stale metadata and teardown rather than WebSocket syntax.
function fakeSession(joinOptions) {
  const observers = new Set();
  return {
    joined: false,
    // EphemeralStore returns the unsubscribe function rather than taking the
    // handler back later, so the fake returns one too.
    ephemeral: { subscribe: (fn) => { observers.add(fn); return () => observers.delete(fn); } },
    watchSource: () => {}, onSwap: () => {}, onFiles: () => () => {},
    open: () => ({ type: "doc-open" }), disconnected() { this.joined = false; },
    leave() { this.left = true; observers.clear(); },
    joinOptions,
  };
}

function fakeCollaboration() {
  let joined;
  return {
    module: { join(options) { joined = fakeSession(options); return joined; } },
    get session() { return joined; },
  };
}

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};

// A replaced boot cannot let old identity or document responses populate the
// new reader, and disposal suppresses both callbacks.
{
  const oldDocument = deferred();
  const newDocument = deferred();
  const oldIdentity = deferred();
  const newIdentity = deferred();
  const documents = [];
  const identities = [];
  let documentRequests = 0;
  let identityRequests = 0;
  const boot = createReaderBoot({
    slug: "example",
    fetcher: () => (++documentRequests === 1 ? oldDocument.promise : newDocument.promise),
    whoami: () => (++identityRequests === 1 ? oldIdentity.promise : newIdentity.promise),
    onDocument: (value) => documents.push(value),
    onIdentity: (value) => identities.push(value),
  });
  const first = boot.start();
  const second = boot.start();
  oldDocument.resolve({ ok: true, json: async () => ({ id: "old" }) });
  oldIdentity.resolve({ name: "old" });
  newDocument.resolve({ ok: true, json: async () => ({ id: "new" }) });
  newIdentity.resolve({ name: "new" });
  await Promise.all([first, second]);
  await new Promise(setImmediate);
  assert.deepEqual(documents, [{ id: "new" }]);
  assert.deepEqual(identities, [{ name: "new" }]);

  const late = deferred();
  let callbacks = 0;
  const disposed = createReaderBoot({ slug: "example", fetcher: () => late.promise, onDocument: () => callbacks++ });
  disposed.start();
  disposed.dispose();
  late.resolve({ ok: true, json: async () => ({ id: "late" }) });
  await new Promise(setImmediate);
  assert.equal(callbacks, 0);
}

// A failed metadata request can open this browser's local copy of a project;
// an ordinary cache miss still follows the normal error path.
{
  const documents = [];
  const errors = [];
  const boot = createReaderBoot({
    slug: "offline",
    fetcher: async () => { throw new Error("network down"); },
    whoami: async () => ({}),
    findLocal: async () => ({ document: { title: "Local paper", role: "editor" } }),
    onDocument: (value) => documents.push(value),
    onError: (error) => errors.push(error.message),
  });
  await boot.start();
  assert.equal(documents[0].title, "Local paper");
  assert.equal(documents[0].local_copy, true);
  assert.deepEqual(errors, []);
}

// HTTP errors carry a status property; network errors do not.
// This allows the reader to distinguish a missing document (404) from
// a server error (5xx) or network failure.
{
  const errors = [];
  const collectError = (error) => errors.push({ message: error.message, status: error.status });

  // A 503 Service Unavailable error carries the status code.
  const boot503 = createReaderBoot({
    slug: "unavailable",
    fetcher: async () => ({ ok: false, status: 503 }),
    whoami: async () => ({}),
    findLocal: async () => { throw new Error("not in cache"); },
    onError: collectError,
  });
  await boot503.start();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, 503);

  // An authorization refusal must reach the reader's sign-in state even if
  // this browser has an older prepared copy; the cache is only for outages.
  errors.length = 0;
  let lookedInCache = false;
  const boot401 = createReaderBoot({
    slug: "private",
    fetcher: async () => ({ ok: false, status: 401 }),
    whoami: async () => ({}),
    findLocal: async () => { lookedInCache = true; return { document: { title: "Cached paper" } }; },
    onError: collectError,
  });
  await boot401.start();
  assert.equal(lookedInCache, false);
  assert.deepEqual(errors, [{ message: "not found", status: 401 }]);

  // A network error (thrown fetch) has no status property.
  errors.length = 0;
  const bootNetwork = createReaderBoot({
    slug: "unreachable",
    fetcher: async () => { throw new Error("network timeout"); },
    whoami: async () => ({}),
    findLocal: async () => { throw new Error("not in cache"); },
    onError: collectError,
  });
  await bootNetwork.start();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, undefined);
}

const context = (values) => {
  const ctx = vm.createContext({ m,
    clearTimeout,
    setTimeout,
    queueMicrotask,
    Promise,
    Uint8Array,
    ArrayBuffer,
    readerDisposed: false,
    // Recomputing the changes is part of what an edit does now; the blocks
    // that care override this to count the calls.
    review: { refresh: () => {} },
    // An edit also puts the readers' copy of the document back on the clock.
    // The block that cares overrides this to count the calls.
    bundle: { keepCurrent: () => {} },
    mayEdit: true,
    publishedBundle: null,
    editing: true,
    latexOutput: "pdf",
    outlineRevision: 0,
    sourceFormat: "",
    typstOutput: "pdf",
    previewPath: "",
    previewReason: "none",
    previewChoices: [],
    lockedFile: "",
    target: { navigation: 0, bump() { this.navigation += 1; } },
    schedule: { generation: 0 },
    SLUG: "doc",
    buildPreferences: { selection: "automatic", backend: "browser", output: "html" },
    session: null,
    diagnosticContext,
    snapshotDigest: async () => "test-render-digest",
    write: () => {},
    ...values,
  });
  ctx.renderCoordinator = createRenderCoordinator({
    navigation: () => ctx.target.navigation,
    source: () => ctx.schedule.generation,
    main: () => ctx.treeNow?.().main || "",
    render: (ticket) => ctx.renderPreview(ticket),
  });
  ctx.renderState = {
    compiling: false, failure: false, failureReason: "",
    lastLatexResult: null, docxArtifact: null,
  };
  ctx.renderStatus = {
    begin: ({ clearFailure = false } = {}) => {
      ctx.renderState.compiling = true;
      if (clearFailure) ctx.renderState.failure = false;
    },
    finish: () => { ctx.renderState.compiling = false; },
    succeeded: () => { ctx.renderState.failure = false; ctx.renderState.failureReason = ""; },
    failed: (reason) => { ctx.renderState.failure = true; ctx.renderState.failureReason = String(reason || "could not render"); },
    resetFailure: () => { ctx.renderState.failure = false; ctx.renderState.failureReason = ""; },
    recordLatex: (result) => { ctx.renderState.lastLatexResult = result; },
    recordLog: (log) => { ctx.renderState.lastLog = log || ""; },
    recordDocx: (value) => { ctx.renderState.docxArtifact = value; },
    clearDocx: () => { ctx.renderState.docxArtifact = null; },
  };
  return ctx;
};

// A render, with the page's answers to "what is true now" as a plain object
// the check can move under it. The renderer and the coordinator are the real
// ones; what used to be a VM realm full of free variables is `facts`.
const preview = (values = {}) => {
  const facts = {
    disposed: false,
    navigation: 0,
    source: 0,
    everPainted: false,
    format: "",
    hasSession: true,
    paintsTheFrame: true,
    latexOutput: "pdf",
    typstOutput: "pdf",
    buildPreferences: { selection: "automatic", backend: "browser", output: "html" },
    localExecution: true,
    ...values.facts,
  };
  const state = {
    compiling: false, failure: false, failureReason: "",
    lastLatexResult: null, docxArtifact: null,
  };
  const status = {
    begin: ({ clearFailure = false } = {}) => {
      state.compiling = true;
      if (clearFailure) state.failure = false;
    },
    finish: () => { state.compiling = false; },
    succeeded: () => { state.failure = false; state.failureReason = ""; },
    failed: (reason) => { state.failure = true; state.failureReason = String(reason || "could not render"); },
    resetFailure: () => { state.failure = false; state.failureReason = ""; },
    recordLatex: (result) => { state.lastLatexResult = result; },
    recordLog: (log) => { state.lastLog = log || ""; },
    recordDocx: (value) => { state.docxArtifact = value; },
    clearDocx: () => { state.docxArtifact = null; },
  };
  const harness = {
    facts,
    state,
    published: [],
    publishedSources: [],
    diagnostics: [],
    sent: [],
    synctex: [],
    remembered: [],
    refreshed: 0,
    tree: values.tree || (() => ({ main: "main.md", texts: { "main.md": "x" }, digests: {} })),
  };
  harness.coordinator = createRenderCoordinator({
    navigation: () => facts.navigation,
    source: () => facts.source,
    main: () => harness.tree().main,
    render: (ticket) => harness.render(ticket),
  });
  harness.render = createPreviewRenderer({
    slug: "doc",
    coordinator: harness.coordinator,
    status,
    // A committed page may be queued until the frame becomes ready.
    framePreview: { publish(payload, sourceGeneration = null) {
      if (values.frameReady !== false) facts.everPainted = true;
      harness.published.push(payload);
      harness.publishedSources.push(sourceGeneration);
    } },
    diagnostics: { rendered: (value) => harness.diagnostics.push(value) },
    renderers: values.renderers,
    snapshotDigest: values.snapshotDigest || (async (tree) => `test-render-digest:${JSON.stringify([tree?.main, tree?.texts])}`),
    diagnosticContext,
    onRendered: values.onRendered,
    parseSynctex: values.parseSynctex,
    checkPdf: values.checkPdf,
    facts: () => facts,
    tree: () => harness.tree(),
    gather: values.gather || (async () => ({ held: { assets: {}, urls: {} }, missing: [] })),
    heading: values.heading || (async () => "Title"),
    lastPage: values.lastPage,
    onRefs: values.onRefs,
    rememberPreview: (path, page, identity) => harness.remembered.push({ path, page, identity }),
    onsynctex: (parsed) => harness.synctex.push(parsed),
    send: (message) => harness.sent.push(message),
    refreshFrame: () => harness.refreshed++,
    repaint: () => { harness.repaints = (harness.repaints || 0) + 1; },
  });
  harness.paint = () => harness.coordinator.request();
  harness.compileNow = () => harness.render.requestManual();
  return harness;
};

// The finished preview retains the project digest captured before the
// asynchronous render, even if the live project metadata changes meanwhile.
{
  const rendered = deferred();
  let finished;
  const harness = preview({
    onRendered: (identity, projectDigest) => { finished = { identity, projectDigest }; },
    facts: { format: "markdown", everPainted: true, projectDigest: "project-at-start",
      buildPreferences: { backend: "local", output: "html" }, localExecution: false },
    tree: () => ({ main: "main.md", texts: { "main.md": "x" }, digests: {} }),
    snapshotDigest: async () => "digest-captured",
    renderers: {
      formatOf: () => "markdown", previewFormatOf: () => "markdown",
      render: (_tree, _title, options) => {
        assert.equal(options.buildPreferences.backend, "browser");
        return rendered.promise;
      }, producesPdf: () => false,
      failurePage: async () => "<p>failure</p>",
    },
  });
  const pending = harness.paint();
  harness.facts.projectDigest = "project-after-edit";
  rendered.resolve({ html: "<p>done</p>", diagnostics: [] });
  await pending;
  assert.deepEqual(finished, {
    identity: "digest-captured", projectDigest: "project-at-start",
  });
}

// A compiler result with neither html nor pdf leaves the existing preview up.
{
  const rendered = deferred();
  const harness = preview({
    facts: { format: "latex", everPainted: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    snapshotDigest: async () => "digest-A",
    heading: async () => "",
    renderers: {
      formatOf: () => "latex", previewFormatOf: () => "latex", render: () => rendered.promise,
      producesPdf: () => true,
      failurePage: async () => "<p>failure</p>",
    },
  });
  const pending = harness.paint();
  rendered.resolve({ pdf: null, diagnostics: [{ severity: "error" }] });
  await pending;
  assert.deepEqual(harness.published, [], "the page that was up stays up");
  assert.deepEqual(harness.sent, [], "and nothing replaces it in the frame");
  // The compile is over even though it produced nothing, so the next one is
  // free to start: a failure must not leave the latch held.
  assert.equal(harness.coordinator.running, false);
  assert.equal(harness.state.compiling, false);
}

// A result for another tree (an agent's compile took this job's place in the
// queue) is neither shown nor kept: the preview asks for a fresh render.
{
  const harness = preview({
    facts: { format: "latex", everPainted: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    snapshotDigest: async () => "digest-A",
    heading: async () => "",
    renderers: {
      formatOf: () => "latex", previewFormatOf: () => "latex",
      render: async () => ({ pdf: new Uint8Array([1]), diagnostics: [], compiledTree: { main: "other.tex", texts: {} } }),
      producesPdf: () => true,
      failurePage: async () => "<p>failure</p>",
    },
  });
  await harness.paint();
  assert.deepEqual(harness.published, [], "another tree's PDF is not shown");
  assert.deepEqual(harness.remembered, [], "nor kept");
  assert.equal(harness.repaints, 1, "a fresh render is requested");
}

// A PDF is checked for accessibility: each failure is an error on the render's
// diagnostics, the PDF is still delivered, and an HTML result is never checked.
{
  const checked = [];
  const harness = preview({
    facts: { format: "latex", everPainted: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    snapshotDigest: async () => "digest-pdf",
    heading: async () => "",
    checkPdf: async (bytes) => { checked.push([...bytes]); return [{ severity: "error", message: "Missing alt text" }]; },
    renderers: {
      formatOf: () => "latex", previewFormatOf: () => "latex", producesPdf: () => true,
      render: async () => ({ pdf: Uint8Array.of(7, 8), diagnostics: [], ok: true }),
      failurePage: async () => "<p>failure</p>",
    },
  });
  await harness.paint();
  assert.deepEqual(checked, [[7, 8]], "the PDF bytes are checked");
  assert.deepEqual([...harness.published[0].bytes], [7, 8], "the PDF is still delivered");
  const [report] = harness.diagnostics.at(-1).diagnostics;
  assert.equal(harness.diagnostics.at(-1).diagnostics.length, 1);
  assert.equal(report.severity, "error");
  assert.equal(report.message, "Missing alt text");
  assert.equal(report.file, "paper.tex", "a check result gets the document's file as its context");
}
{
  let calls = 0;
  const harness = preview({
    facts: { format: "latex", latexOutput: "html" },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    heading: async () => "",
    checkPdf: async () => { calls++; return [{ severity: "error", message: "never" }]; },
    renderers: {
      formatOf: () => "latex", previewFormatOf: () => "latex", producesPdf: () => true,
      render: async () => ({ html: "<p>page</p>", diagnostics: [] }),
    },
  });
  await harness.paint();
  assert.equal(calls, 0, "an HTML result is not checked");
  assert.equal(harness.diagnostics.at(-1).diagnostics.length, 0);
}

// HTML is every format's default output, and a render does not ask whether
// the source pane is open before honouring it: somebody who only reads a
// LaTeX document is handed the same flow page as the author typing it.
{
  const asked = [];
  const harness = preview({
    facts: { format: "latex", latexOutput: "html" },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    heading: async () => "",
    renderers: {
      formatOf: () => "latex",
      previewFormatOf: () => "latex",
      producesPdf: () => true,
      render: (_tree, _title, options) => {
        asked.push(options.format);
        return Promise.resolve({ html: "<p>page</p>", diagnostics: [] });
      },
    },
  });
  await harness.paint();
  assert.deepEqual(asked, ["html"], "the default output is asked for, editing or not");
  assert.equal(harness.published.at(-1)?.kind, "html", "and a flow page is what reaches the frame");
}

// The engine's source map rides along with the flow page, and is absent when
// the engine did not return one.
{
  const harness = preview({
    facts: { format: "latex", latexOutput: "html" },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    heading: async () => "",
    renderers: {
      formatOf: () => "latex",
      previewFormatOf: () => "latex",
      producesPdf: () => true,
      render: () => Promise.resolve({ html: "<p>page</p>", sources: ["paper.tex", null], diagnostics: [] }),
    },
  });
  await harness.paint();
  assert.deepEqual(harness.published.at(-1)?.sources, ["paper.tex", null]);
}
{
  const harness = preview({
    facts: { format: "latex", latexOutput: "html" },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    heading: async () => "",
    renderers: {
      formatOf: () => "latex",
      previewFormatOf: () => "latex",
      producesPdf: () => true,
      render: () => Promise.resolve({ html: "<p>page</p>", diagnostics: [] }),
    },
  });
  await harness.paint();
  assert.equal("sources" in harness.published.at(-1), false);
}

// A frame showing something this render does not own is refreshed rather than
// painted over.
{
  const harness = preview({
    facts: { paintsTheFrame: false },
    renderers: { formatOf: () => assert.fail("nothing is compiled for a frame this render does not own"), previewFormatOf: () => assert.fail("nothing is compiled for a frame this render does not own"), producesPdf: () => false },
  });
  await harness.paint();
  assert.equal(harness.refreshed, 1);
  assert.deepEqual(harness.published, []);
}

// A LaTeX HTML compile that finishes after the source moved on: dropped by
// default, shown when the page compiles continuously.
for (const continuous of [false, true]) {
  const rendered = deferred();
  // The text really changes, so the result is for older text and not a
  // bookkeeping-only commit of the same tree.
  let text = "x";
  const harness = preview({
    facts: { format: "latex", latexOutput: "html", latexContinuous: continuous },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": text }, digests: {} }),
    heading: async () => "",
    renderers: {
      formatOf: () => "latex",
      previewFormatOf: () => "latex",
      producesPdf: () => true,
      render: () => rendered.promise,
    },
  });
  const pending = harness.paint();
  text = "xy";
  harness.facts.source += 1;
  rendered.resolve({ html: "<p>page</p>", diagnostics: [] });
  await pending;
  assert.equal(
    harness.published.some((payload) => payload.kind === "html"),
    continuous,
    continuous ? "a continuous compile shows its result after an edit" : "a result for older text is dropped",
  );
}

console.log("reader-races: all checks passed");

// A nested edit schedules the preview without rebuilding the directory.
{
  let refreshes = 0;
  let changes = 0;
  // Containers are named by id, so the fakes are ids rather than objects. The
  // session says which of them are the directory, exactly as the real one
  // does: the texts, their paths, the figures and the metadata.
  const files = { id: "cid:root-files:Map" };
  const paths = { id: "cid:root-paths:Map" };
  const openText = { id: "cid:1@1:Text" };
  const directory = new Set([files.id, paths.id, "cid:root-assets:Map", "cid:root-meta:Map"]);
  const active = { files,
    directoryChanged: (events) => !Array.isArray(events) || events.some((event) => directory.has(event.target)) };
  let targets = 0;
  const origins = [];
  const ctx = context({ session: active, searchRevision: 0, refreshFiles: () => refreshes++, sourceChanged: (options) => { changes++; origins.push(Boolean(options?.remote)); }, schedule: { scheduleTarget: () => targets++ } });
  vm.runInContext(body("  function filesChanged(events, active = session, by = \"local\")", "  function refreshPeers()"), ctx);
  ctx.events = [{ target: "cid:2@1:Text" }];
  vm.runInContext("filesChanged(events)", ctx);
  assert.equal(refreshes, 0, "an edit inside a file does not rebuild the directory");
  assert.equal(changes, 1, "but it does repaint the preview");
  assert.equal(targets, 1, "and it asks for the preview target to be worked out again");
  ctx.events = [{ target: openText.id }];
  vm.runInContext("filesChanged(events)", ctx);
  assert.equal(changes, 2, "an edit to the open file is heard here too, since no watcher is bound to it");
  ctx.events = [{ target: files.id }];
  vm.runInContext("filesChanged(events)", ctx);
  vm.runInContext("filesChanged({})", ctx);
  assert.equal(refreshes, 2, "a change to the directory rebuilds it");
  assert.equal(changes, 4);
  assert.deepEqual(origins, [false, false, false, false], "this browser's own edits are local");
  // A collaborator's batch arrives as an import, and the repaint is told so.
  ctx.events = [{ target: "cid:2@1:Text" }];
  vm.runInContext("filesChanged(events, session, 'import')", ctx);
  assert.equal(origins.at(-1), true, "an imported edit is a remote one");
  changes -= 1;
  // One commit is one batch, so a batch that touches both an included file and
  // the directory rebuilds the list once and repaints once.
  // A rename moves a name in `paths` and touches nothing else. The list used
  // to be redrawn only for the texts, so a renamed file kept its old name on
  // screen until the page was reloaded.
  ctx.events = [{ target: paths.id }];
  vm.runInContext("filesChanged(events)", ctx);
  assert.equal(refreshes, 3, "a rename rebuilds the directory");
  assert.equal(changes, 5);
  ctx.events = [{ target: "cid:2@1:Text" }, { target: files.id }];
  vm.runInContext("filesChanged(events)", ctx);
  assert.equal(changes, 6, "one batch schedules one repaint");
  assert.equal(refreshes, 4, "and one rebuild");
  const other = { files: { id: "cid:root-files:Map" }, text: { id: "cid:9@9:Text" }, directoryChanged: () => false };
  ctx.events = [{ target: "cid:2@1:Text" }];
  ctx.other = other;
  vm.runInContext("filesChanged(events, other)", ctx);
  assert.equal(changes, 6, "stale session events are ignored");
}

// LaTeX configuration follows format/session lifetime. Build settings are
// browser-local and no longer observe collaborative metadata.
{
  const releases = [];
  const configurations = [];
  const cancellations = [];
  const outputs = [];
  let paints = 0;
  const makeSession = () => {
    const observers = new Set();
    let settings = { engine: "auto" };
    return {
      observers, writes: [],
      meta: { observe: (fn) => observers.add(fn), unobserve: (fn) => observers.delete(fn) },
      latexSettings: () => settings,
      setLatexSettings(value) { this.writes.push(value); settings = { ...settings, ...value }; },
      change(value) {
        settings = { ...settings, ...value };
        for (const fn of observers) fn({ changes: { keys: new Map([["latex.engine", {}]]) } });
      },
    };
  };
  const first = makeSession();
  const settings = createBuildSettings({
    slug: "project",
    origin: "https://app.example",
    read: () => ({ selection: "automatic", backend: "browser", engine: "auto" }),
    paint: () => paints++,
    latex: {
      configure: (value) => configurations.push(value),
      cancel: () => cancellations.push("all"),
      cancelPreview: () => cancellations.push("preview"),
      setPreviewOutput: (value) => outputs.push(value),
      setSettings: () => assert.fail("a view change must keep the installed compiler settings"),
      // Compiler releases are mirror-global. Reader setup must not fetch a
      // release list or write an automatic project pin.
      releases: () => { throw new Error("reader must not load compiler releases"); },
    },
  });
  settings.configureLatex("latex", first, "anonymous");
  settings.configureLatex("latex", first, "anonymous");
  assert.equal(configurations.length, 1, "one session is configured once");
  assert.equal(configurations[0].project, "project");
  assert.equal(first.observers.size, 0);
  assert.equal(paints, 0);
  settings.choose({ selection: "automatic", backend: "browser", engine: "auto", format: "latex", output: "pdf" }, "latex");
  assert.deepEqual(outputs, ["pdf"]);
  settings.configureLatex("markdown", first, "anonymous");
  settings.follow({ format: "markdown", user: "anonymous" });
  settings.configureLatex("latex", first, "anonymous");
  settings.follow({ format: "latex", user: "anonymous" });
  assert.equal(configurations.length, 1, "returning to LaTeX keeps its compiler configuration");
  assert.deepEqual(cancellations, ["preview"]);
  assert.equal(first.observers.size, 0);
  assert.equal(first.writes.length, 0);
  const second = makeSession();
  settings.configureLatex("latex", second, "anonymous");
  assert.deepEqual(cancellations, ["preview", "all"], "session replacement retires protected work");
  assert.equal(first.observers.size, 0);
  assert.equal(second.observers.size, 0);
  assert.equal(first.writes.length, 0);
  assert.equal(second.writes.length, 0);
  assert.equal(releases.length, 0, "readers must not load or pin a compiler release");
  settings.stopLatex();
  assert.deepEqual(cancellations, ["preview", "all", "all"]);
  assert.equal(second.observers.size, 0);
  // A cold reader has no edit permission and still compiles from source.
  settings.configureLatex("latex", makeSession(), "anonymous");
  assert.equal(releases.length, 0, "readers must not pin the default release");
  settings.stopLatex();
}

// A build preference belongs to one reader on one browser. Signing in is a
// different reader, so what the last one had running is interrupted; loading
// the same reader's preference again is not, because source hydration and
// later source changes own the rendering.
{
  const interrupted = [];
  const build = (read) => createBuildSettings({
    slug: "project",
    origin: "https://app.example",
    read,
    latex: { configure: () => {}, cancel: () => {}, setSettings: () => {} },
    interrupt: () => interrupted.push(true),
  });
  const settings = build((scope, format) =>
    ({ selection: "tool", backend: "local", engine: "xelatex", output: "pdf", user: scope.user, format }));
  settings.follow({ format: "typst", user: "anonymous" });
  assert.deepEqual(interrupted, [], "the first load interrupts nothing");
  settings.follow({ format: "typst", user: "anonymous" });
  assert.deepEqual(interrupted, [], "the same reader's preference, again, interrupts nothing");
  settings.follow({ format: "typst", user: "google:ada" });
  assert.equal(interrupted.length, 1, "signing in is a different reader");
  assert.equal(settings.state.preferences.user, "google:ada", "and their preference is the one loaded");

  // A preference chosen by hand interrupts whatever was rendering.
  settings.choose({ selection: "tool", backend: "browser" }, "typst");
  assert.equal(interrupted.length, 2);
}

// What a preference says about the outputs. Where a format renders is not
// stored in the page's state: the pane asks the preference, and Run code
// decides whether the answer applies.
{
  const local = { selection: "automatic", backend: "local", output: "pdf" };
  const settings = createBuildSettings({
    slug: "project", origin: "https://app.example",
    read: () => local,
    latex: { configure: () => {}, cancel: () => {}, setSettings: () => {} },
  });

  // A remembered local preference, loaded for any format, leaves the preview
  // modes out of the state entirely.
  for (const format of ["markdown", "typst", "quarto"]) {
    settings.follow({ format, user: "anonymous" });
    assert.equal(settings.state.preferences.backend, "local");
    assert.equal("typstPreviewMode" in settings.state, false);
    assert.equal("quartoPreviewMode" in settings.state, false);
  }

  // The output each format produces follows the preference it was loaded or
  // chosen with, and anything that is not a PDF is a flow page.
  settings.choose({ ...local, output: "html" }, "typst");
  assert.equal(settings.state.typstOutput, "html");
  settings.choose({ ...local, output: "pdf" }, "typst");
  assert.equal(settings.state.typstOutput, "pdf");
  settings.choose({ ...local, output: "docx" }, "typst");
  assert.equal(settings.state.typstOutput, "html", "an output that is not paged falls back to the default flow page");
  settings.choose({ selection: "automatic", backend: "browser", output: "html" }, "latex");
  assert.equal(settings.state.latexOutput, "html");
}

// A worker result still advances the preview after a keystroke. Requests made
// during compilation coalesce into one render of the latest source.
for (const invalidate of [null, "navigation", "main"]) {
  const first = deferred();
  const second = deferred();
  const calls = [];
  const delivered = [];
  const diagnostics = [];
  let text = "first";
  let main = "main.md";
  const harness = preview({
    facts: { format: "markdown", everPainted: true },
    tree: () => ({ main, texts: { [main]: text }, digests: {} }),
    renderers: {
      formatOf: () => "markdown",
      previewFormatOf: () => "markdown",
      producesPdf: () => false,
      render: (tree) => {
        calls.push(tree);
        return calls.length === 1 ? first.promise : second.promise;
      },
    },
  });
  const pending = harness.paint();
  await Promise.resolve();
  text = "intermediate";
  harness.facts.source++;
  await harness.paint();
  text = "latest";
  harness.facts.source++;
  if (invalidate === "navigation") harness.facts.navigation++;
  if (invalidate === "main") main = "other.md";
  await harness.paint();
  assert.equal(calls.length, 1, "only one compile can be in flight");
  first.resolve({ html: "first", diagnostics: [] });
  await pending;
  await new Promise(setImmediate);
  delivered.push(...harness.published.map((payload) => payload.html));
  diagnostics.push(...harness.diagnostics);
  assert.deepEqual(delivered, invalidate ? [] : ["first"]);
  assert.equal(diagnostics.length, 0, "outdated diagnostics stay hidden");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].texts[main], "latest");
  second.resolve({ html: "latest", diagnostics: [] });
  await new Promise(setImmediate);
  assert.equal(harness.published.at(-1).html, "latest");
  assert.equal(harness.coordinator.running, false);
}

// A peer's edit advances the source generation and refreshes the rows of the
// Changes panel, because an edit can move or remove the change it lands in.
{
  let rescheduled = 0;
  const ctx = context({
    painted: createPainted(),
    mayEdit: true, publishedBundle: null,
    outlineRevision: 0, sourceFormat: "", editing: false,
    schedule: createSourceSchedule({ editing: () => false, format: () => "", setTimer: () => 1, clearTimer: () => {} }),
    diagnosticPainter: { typed: () => {} },
    bundle: { keepCurrent: () => { rescheduled += 1; } },
  });
  vm.runInContext(body("  function sourceChanged({ remote = false } = {})", "  /* ------------------------------------------------------- keeping in step */"), ctx);
  vm.runInContext("sourceChanged()", ctx);
  assert.equal(ctx.schedule.generation, 1);
  assert.equal(rescheduled, 0, "an edit never schedules a stored reader rendition");
}

// The Changes rows come from the document's own pending changes, with the
// file path and the starting line from the session, and a selection that no
// longer exists is let go.
{
  const doc = new LoroDoc();
  const files = doc.getMap("files");
  files.setContainer("f1", new LoroText()).insert(0, "the\ncat sat");
  files.setContainer("f2", new LoroText()).insert(0, "gone");
  doc.commit();
  const [replacement] = trackedSplice(doc, "f1", 4, 7, "tabby", { who: "acct-1", author: "Ada" }, { now: 5 });
  const [deletion] = trackedSplice(doc, "f2", 0, 4, "", { who: "agent:x", author: "X" }, { now: 6, run: "run-1" });
  doc.commit();

  let session = { doc, pathOf: (id) => id === "f1" ? "one.md" : "one (2).md", textOf: (id) => (id === "f1" ? files.get(id) : null) };
  let mayEdit = true;
  let nextTimer = 0;
  const timers = new Map();
  const review = createReviewState({
    session: () => session,
    mayEdit: () => mayEdit,
    setTimer: (callback, delay) => {
      assert.equal(delay, 200);
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimer: (id) => timers.delete(id),
  });
  function settle() {
    assert.equal(timers.size, 1);
    const [[id, callback]] = timers;
    timers.delete(id);
    callback();
  }

  review.state.selected = "old";
  review.attach(session);
  review.refresh();
  assert.deepEqual(review.state.rows, [], "rows settle at the end of the coalescing window");
  settle();
  const expected = {
    [replacement]: { id: replacement, file_id: "f1", path: "one.md", author: "Ada", who: "acct-1", run: "", at: 5, position: 4, line: 2, before: "cat", after: "tabby" },
    [deletion]: { id: deletion, file_id: "f2", path: "one (2).md", author: "X", who: "agent:x", run: "run-1", at: 6, position: 0, before: "gone", after: "" },
  };
  assert.deepEqual(Object.keys(expected).length, 2);
  const orderedIds = listChanges(doc).map(({ id }) => id);
  assert.equal(orderedIds.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(review.state.rows)), orderedIds.map((id) => expected[id]),
    "each pending change becomes one row in document order");
  assert.equal(review.state.selected, null, "a selected change that is gone is let go");
  review.state.selected = deletion;
  session.pathOf = (id) => id === "f1" ? "one.md" : "renamed.md";
  doc.getMap("paths").set("f2", "renamed.md");
  doc.commit();
  await Promise.resolve();
  settle();
  assert.equal(review.state.rows.find((row) => row.id === deletion).path, "renamed.md");
  assert.equal(review.state.selected, deletion, "a selected change that is still pending stays selected");

  session = { doc: new LoroDoc(), pathOf: () => "", textOf: () => null };
  review.attach(session);
  const replacementTimer = nextTimer;
  doc.getMap("metadata").set("test", false);
  doc.commit();
  await Promise.resolve();
  assert.equal(nextTimer, replacementTimer, "the retired document no longer schedules refreshes");
  settle();
  assert.deepEqual(review.state.rows, [], "the replacement document determines live rows");
  assert.equal(review.state.selected, null);

  mayEdit = false;
  const active = session;
  session = null;
  review.attach(session);
  review.publish([{ id: "published" }]);
  settle();
  assert.equal(review.state.rows[0].id, "published", "a sessionless reader keeps published rows");

  mayEdit = true;
  review.refresh();
  settle();
  assert.deepEqual(review.state.rows, [], "a sessionless editor clears rows");

  session = active;
  review.attach(session);
  review.dispose();
  assert.equal(timers.size, 0, "teardown cancels the pending refresh");
  session.doc.getMap("metadata").set("test", true);
  session.doc.commit();
  await Promise.resolve();
  assert.equal(timers.size, 0, "teardown retires the subscription");
}

// A published project supplies the file path and line along with each change.
{
  const published = [
    { id: "b", file: "f2", path: "appendix.md", who: "agent:x", author: "X", run: "run-1", at: 6, from: 0, line: 1, deleted: "gone", inserted: "" },
    { id: "a", file: "f1", path: "paper.md", who: "acct-1", author: "Ada", run: null, at: 5, from: 4, line: 2, deleted: "cat", inserted: "tabby" },
  ];
  const review = createReviewState({ session: () => null, mayEdit: () => false });
  review.state.selected = "old";
  review.publish(published);
  assert.deepEqual(review.state.rows, [
    { id: "b", file_id: "f2", path: "appendix.md", author: "X", who: "agent:x", run: "run-1", at: 6, position: 0, line: 1, before: "gone", after: "" },
    { id: "a", file_id: "f1", path: "paper.md", author: "Ada", who: "acct-1", run: "", at: 5, position: 4, line: 2, before: "cat", after: "tabby" },
  ]);
  assert.equal(review.state.selected, null);
  review.state.selected = "a";
  review.publish(undefined);
  assert.deepEqual(review.state.rows, []);
  assert.equal(review.state.selected, null);
}

// Loro may notify the main-text observer from inside CodeMirror's update
// listener. Diagnostic painting must wait until that update has returned;
// otherwise Editor.setDiagnostics dispatches a forbidden nested update.
{
  let inEditorUpdate = true;
  let paintedDiagnostics = 0;
  const ctx = context({
    painted: createPainted(),
    quartoFreshnessSerial: 0, sourceFormat: "quarto", quartoView: "draft",
    previewPath: "main.qmd",
    schedule: createSourceSchedule({
      editing: () => true, format: () => "quarto", paint: () => {},
      requestFrame: () => 1, cancelFrame: () => {}, setTimer: () => 1, clearTimer: () => {},
    }),
    session: {
      idOf: () => "main", textOf: () => ({ toString: () => "# Draft\n" }),
    },
    quarto: { parseQuarto: () => ({ diagnostics: [], source: "# Draft\n" }) },
    diagnosticsController: { render: () => {
      if (inEditorUpdate) throw new Error("nested CodeMirror update");
      paintedDiagnostics++;
    } },
    diagnosticPainter: { typed: () => {} }, diagnosticContext,
    editing: true, pdfOutput: false,
  });
  vm.runInContext(body("  function sourceChanged({ remote = false } = {})", "  /* ------------------------------------------------------- keeping in step */"), ctx);
  vm.runInContext("sourceChanged()", ctx);
  inEditorUpdate = false;
  await new Promise(queueMicrotask);
  assert.equal(paintedDiagnostics, 1, "diagnostics paint after the editor update returns");
}

// A Quarto document with Run code off paints its Markdown draft like any other
// draft format -- nothing rendered is ever uploaded, so there is no saved
// bundle left to prefer over it.
{
  const builds = [];
  const harness = preview({
    facts: { format: "quarto", everPainted: true },
    tree: () => ({ main: "main.qmd", texts: { "main.qmd": "source" }, digests: {} }),
    renderers: {
      formatOf: () => "quarto", previewFormatOf: () => "quarto", producesPdf: () => false,
      render: async (_tree, _title, options) => {
        builds.push(options.buildPreferences);
        return { html: "<p>draft</p>", diagnostics: [] };
      },
    },
  });
  await harness.paint();
  assert.equal(builds.length, 1, "a Quarto document compiles its own draft");
  assert.equal(harness.published[0].kind, "html");
  assert.equal(harness.published[0].html, "<p>draft</p>");

  // Quarto is drawn by this browser even with Run code on and a format set to
  // this computer: its code runs only on an explicit Run.
  harness.facts.buildPreferences = { selection: "automatic", backend: "local", output: "html" };
  harness.facts.localExecution = true;
  await harness.paint();
  assert.equal(builds.at(-1).backend, "browser");

  // And a reader who has not approved execution gets the Markdown it is,
  // rather than code this browser was never given permission to run.
  harness.facts.localExecution = false;
  await harness.paint();
  assert.deepEqual(builds.at(-1), { selection: "automatic", backend: "browser", output: "html" });
}

// Typst follows the PDF lifecycle too: one compile in flight, latest request
// queued, and an older PDF cannot replace the newer source snapshot.
{
  const first = deferred();
  const second = deferred();
  const calls = [];
  const delivered = [];
  const held = [];
  const diagnostics = [];
  let text = "first";
  const harness = preview({
    facts: { format: "typst" },
    tree: () => ({ main: "main.typ", texts: { "main.typ": text }, digests: {} }),
    snapshotDigest: async (tree) => `digest-typst:${tree.texts["main.typ"]}`,
    renderers: {
      formatOf: () => "typst",
      previewFormatOf: () => "typst",
      producesPdf: () => true,
      render: (tree) => {
        calls.push(tree);
        return calls.length === 1 ? first.promise : second.promise;
      },
    },
  });
  const pending = harness.paint();
  await new Promise(setImmediate);
  text = "latest";
  harness.facts.source++;
  await harness.paint();
  assert.equal(calls.length, 1, "Typst keeps one PDF compile active");
  first.resolve({ pdf: Uint8Array.of(1), diagnostics: [] });
  await pending;
  await new Promise(setImmediate);
  assert.equal(calls.length, 2, "Typst queues the latest source snapshot");
  second.resolve({ pdf: Uint8Array.of(2), diagnostics: [] });
  await new Promise(setImmediate);
  delivered.push(...harness.published.map((payload) => payload.bytes[0]));
  diagnostics.push(...harness.diagnostics);
  held.push(...harness.sent);
  assert.deepEqual(delivered, [1, 2], "Typst may show an intermediate PDF, then the latest one");
  assert.equal(held.length, 0, "Typst output is transient and is never retained");
  assert.equal(diagnostics.length, 1, "an intermediate Typst PDF cannot clear newer diagnostics");
}

// A first Typst compile that returns structured diagnostics must leave the
// reader in its explicit PDF failure state instead of a blank frame.
{
  const renderers = {
    formatOf: () => "typst", previewFormatOf: () => "typst", producesPdf: () => true,
    render: async () => ({ pdf: null, diagnostics: [{ severity: "error", message: "broken" }] }),
    failurePage: async () => null,
  };
  let tree = () => ({ main: "main.typ", texts: { "main.typ": "bad" }, digests: {} });
  const harness = preview({
    facts: { format: "typst" },
    tree: () => tree(),
    snapshotDigest: async (tree) => `digest-typst:${JSON.stringify(tree.texts)}`,
    renderers,
  });
  harness.tree = () => tree();
  await harness.paint();
  assert.equal(harness.state.failure, true, "structured Typst diagnostics set the PDF failure state");
  assert.deepEqual(
    harness.published, [],
    "a failed first Typst compile leaves no blank success preview",
  );

  // A compiler setup failure has neither a TeX log nor source diagnostics.
  // Its structured reason must reach the failure pane.
  harness.facts.format = "latex";
  tree = () => ({ main: "main.tex", texts: { "main.tex": "source" }, digests: {} });
  renderers.formatOf = () => "latex";
  renderers.previewFormatOf = () => "latex";
  renderers.render = async () => ({ pdf: null, log: "", diagnostics: [], failure: { message: "The mirror has no engine release" } });
  await harness.paint();
  assert.equal(harness.state.failureReason, "The mirror has no engine release");

  // HTML conversion errors belong to the source snapshot that caused them.
  const pendingHtml = deferred();
  harness.facts.latexOutput = "html";
  harness.state.failure = false;
  harness.state.failureReason = "";
  renderers.render = (_tree, _title, options) => {
    assert.equal(options.format, "html");
    return pendingHtml.promise;
  };
  const htmlPaint = harness.paint();
  await new Promise(setImmediate);
  harness.facts.source++;
  pendingHtml.reject(new Error("old conversion failed"));
  await htmlPaint;
  assert.equal(harness.state.failure, false, "an old HTML error cannot mark a newer edit failed");
  assert.equal(harness.state.failureReason, "");
}
console.log("reader-races: continuous preview, render coalescing and navigation guards passed");

// Closing the page is held when the opening says the work is at risk. What
// counts as at risk is the opening's, and is checked in opening-sequence.mjs.
{
  const unloadBody = body("  function beforeUnload(event)", "  // The arrangement is changed");
  const closing = (ctx) => {
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    ctx.beforeUnload(event);
    return event.prevented;
  };
  const web = context({ atRisk: false });
  vm.runInContext(unloadBody, web);
  assert.equal(closing(web), false);
  web.atRisk = true;
  assert.equal(closing(web), true);
}

// Reconnect metadata is checked before the old session can send its CRDT.
// A late response from an older reconnect attempt cannot re-open the room.
{
  const first = deferred();
  const second = deferred();
  const sent = [];
  const states = [];
  const rooms = [];
  let fetches = 0;
  const fake = fakeCollaboration();
  const collaboration = createReaderCollaboration({
    slug: "example", fetcher: () => (++fetches === 1 ? first.promise : second.promise),
    openRoom: (_slug, options) => {
      rooms.push(options);
      // Like room.js, a socket send reports success as { ok: true }.
      return { send: (message) => { sent.push(message); return { ok: true, via: "socket" }; }, sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onConnected: (up) => states.push(up),
  });
  collaboration.start({ created_at: "first", role: "editor" });
  const active = fake.session;
  active.joinOptions.send({ type: "doc-update", update: "held" });
  assert.equal(sent.length, 0, "nothing is sent while the socket is connecting");
  await rooms[0].onConnected(true);
  assert.equal(sent.length, 1, "the initial y-open is sent when the socket opens");
  assert.equal(collaboration.syncStatus().opensSent, 1, "a normal open reports one open sent");
  assert.equal(fetches, 0, "the first open trusts the document the boot just fetched");
  const stale = rooms[0].onConnected(false);
  const current = rooms[0].onConnected(true);
  second.resolve({ ok: true, json: async () => ({ created_at: "first", role: "editor" }) });
  await current;
  first.resolve({ ok: true, json: async () => ({ created_at: "first", role: "editor" }) });
  await stale;
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 2, "only the current reconnect re-opens");
  collaboration.close();
  assert.equal(active.left, true);
}

// A document restored from the offline copy may have been replaced while this
// browser was away, so even the first open checks it before sending.
{
  const sent = [];
  let changed = 0;
  let fetches = 0;
  const fake = fakeCollaboration();
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => { fetches++; return { ok: true, json: async () => ({ created_at: "second", role: "editor" }) }; },
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: () => changed++,
  });
  collaboration.start({ created_at: "first", role: "editor", local_copy: true });
  await roomOptions.onConnected(true);
  collaboration.close();
  assert.equal(fetches, 1, "a local copy is re-checked on the first open");
  assert.equal(changed, 1, "a replaced document invalidates the local copy");
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 0);
}

// A record saved before can_moderate and can_see_sharing were kept has no
// value for them. Those fields are unknown, so a matching server document
// re-opens the local copy instead of reloading the page.
{
  const sent = [];
  const changes = [];
  const fake = fakeCollaboration();
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => ({
      ok: true,
      json: async () => ({ created_at: "first", role: "editor", can_edit: true, can_moderate: false, can_see_sharing: true }),
    }),
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: (reason) => changes.push(reason),
  });
  collaboration.start({ created_at: "first", role: "editor", can_edit: true, local_copy: true });
  roomOptions.onConnected(false);
  await roomOptions.onConnected(true);
  collaboration.close();
  assert.deepEqual(changes, [], "unknown saved flags do not count as a capability change");
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 1, "the local copy sends doc-open");
}

// A local copy whose saved role differs from the live role is a capability change.
{
  const sent = [];
  const changes = [];
  const fake = fakeCollaboration();
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => ({ ok: true, json: async () => ({ created_at: "first", role: "commenter", can_edit: false }) }),
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: (reason) => changes.push(reason),
  });
  collaboration.start({ created_at: "first", role: "editor", can_edit: true, local_copy: true });
  await roomOptions.onConnected(true);
  collaboration.close();
  assert.deepEqual(changes, ["capability"], "a changed role invalidates the local copy");
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 0);
}

// Only the UUID-confirmed capability change supplies metadata for updating
// the offline project. Neither old session may reopen while close is pending.
for (const documentId of ["original", "replacement"]) {
  const sent = [];
  const reports = [];
  const fake = fakeCollaboration();
  let roomOptions;
  let fetches = 0;
  const latest = { document_id: documentId, role: "suggester", can_edit: false };
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => {
      fetches++;
      return { ok: true, json: async () => latest };
    },
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: (reason, metadata) => reports.push({ reason, metadata }),
  });
  collaboration.start({ document_id: "original", role: "editor", can_edit: true });
  await roomOptions.onConnected(true);
  await roomOptions.onConnected(false);
  await roomOptions.onConnected(true);
  collaboration.close();
  assert.equal(fetches, 1, "invalidated room never rechecks or rejoins");
  assert.equal(sent.filter(message => message.type === "doc-open").length, 1);
  assert.deepEqual(reports, documentId === "original"
    ? [{ reason: "capability", metadata: latest }]
    : [{ reason: "document", metadata: undefined }]);
}

// A recreated document or changed capability invalidates the old session and
// never sends its state vector back to the new server.
for (const latest of [
  { created_at: "second", role: "editor" },
  { created_at: "first", role: "reader" },
]) {
  const sent = [];
  let changed = 0;
  let fetches = 0;
  const fake = fakeCollaboration();
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example", fetcher: async () => ({ ok: true, json: async () => (++fetches === 1
      ? { created_at: "first", role: "editor" }
      : latest) }),
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: () => changed++,
  });
  collaboration.start({ created_at: "first", role: "editor" });
  await roomOptions.onConnected(false);
  await roomOptions.onConnected(true);
  collaboration.close();
  assert.equal(changed, 1, "changed metadata invalidates the old session");
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 0, "the invalidated session never opens");
}

test("an editor downgrade during reconnect blocks pending draft traffic", async () => {
  const sent = [];
  const changes = [];
  let roomOptions;
  let state;
  let finishMetadata;
  const document = { document_id: "a1477782-b5b9-4b1a-93d7-d90092c58828", role: "editor" };
  const downgraded = { ...document, role: "reader" };
  const metadata = new Promise(resolve => { finishMetadata = resolve; });
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: () => metadata,
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: message => { sent.push(message); return { ok: true }; }, close() {} };
    },
    collab: { join: createProjectSession },
    getCanEdit: () => true,
    onState: next => { state = next; },
    onDocumentChanged: (reason, latest) => changes.push({ reason, latest }),
  });
  try {
    const active = collaboration.start(document);
    await roomOptions.onConnected(true);
    await active.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    sent.length = 0;

    const disconnect = roomOptions.onConnected(false);
    const id = active.addText("draft.md", "offline draft");
    assert.equal(state.pending, 1);
    const reconnect = roomOptions.onConnected(true);
    finishMetadata({ ok: true, json: async () => downgraded });
    await Promise.all([disconnect, reconnect]);

    assert.deepEqual(changes, [{ reason: "capability", latest: downgraded }]);
    assert.deepEqual(sent, [], "the downgraded room receives neither a vector nor an update");
    assert.equal(active.textOf(id).toString(), "offline draft");
    assert.equal(state.pending, 1, "the downgrade does not settle the server save");
    assert.equal(state.serverDurable, false);
  } finally {
    collaboration.close();
  }
});

// Revocation and deletion can be reported before the room protocol handshake.
for (const status of [401, 403, 404, 429, 503]) {
  const sent = [];
  const changes = [];
  let roomOptions;
  const fake = fakeCollaboration();
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => ({ ok: false, status }),
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: (message) => sent.push(message), sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onDocumentChanged: (reason) => changes.push(reason),
  });
  collaboration.start({ created_at: "first", role: "editor" });
  await roomOptions.onConnected(true);
  await roomOptions.onConnected(false);
  collaboration.close();
  assert.deepEqual(changes, status === 429 || status >= 500 ? [] : ["document"],
    `${status} distinguishes an outage from lost authority`);
  assert.equal(sent.filter((message) => message.type === "doc-open").length, 1,
    `${status} during disconnect does not send another doc-open`);
}

// A failed room close can be retried without reopening callbacks or leaving
// the session a second time.
{
  const fake = fakeCollaboration();
  const failure = new Error("room close failed");
  let roomOptions;
  let roomCloses = 0;
  let sessionLeaves = 0;
  const events = [];
  const collaboration = createReaderCollaboration({
    slug: "example",
    openRoom: (_slug, options) => {
      roomOptions = options;
      return {
        close() {
          if (++roomCloses === 1) throw failure;
        },
      };
    },
    collab: fake.module,
    getCanEdit: () => true,
    onConnected: () => events.push("connected"),
    onMessage: () => events.push("message"),
    onState: () => events.push("state"),
  });
  collaboration.start({ created_at: "first", role: "editor" });
  const leave = fake.session.leave.bind(fake.session);
  fake.session.leave = () => { sessionLeaves++; leave(); };

  assert.throws(() => collaboration.close(), (error) => error === failure);
  await roomOptions.onConnected(true);
  roomOptions.onMessage({ type: "doc-peers", count: 2 });
  fake.session.joinOptions.onState({ pending: 1 });
  assert.deepEqual(events, []);
  collaboration.close();
  collaboration.close();
  assert.equal(sessionLeaves, 1);
  assert.equal(roomCloses, 2);
}

// Late notifications cannot reach a disposed reader. Two halves: the session
// used here is the real one, with a persistence adapter whose write lands
// after teardown; and a deliberately unguarded fake, which is what makes this
// a check of the collaboration owner rather than of the session's own guard.
{
  const states = [];
  let handlers = null;
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => ({ ok: true, json: async () => ({ created_at: "first", role: "editor" }) }),
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: () => {}, sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: {
      join: (options) => createProjectSession({
        ...options,
        presenceId: () => "late-write",
        persistence: {
          open(_doc, events) {
            handlers = events;
            return { close() {} };
          },
        },
      }),
    },
    getCanEdit: () => true,
    onState: (state) => states.push(state),
  });
  collaboration.start({ created_at: "first", role: "editor" });
  handlers.hydrated();
  assert.ok(states.length > 0, "a live session reports its persistence state");
  const before = states.length;
  collaboration.close();
  // The adapter was closed, but a write it had already begun still completes.
  handlers.writing(1);
  handlers.persisted();
  handlers.failed(new Error("quota full"));
  assert.equal(states.length, before, "a closed collaboration delivers no persistence state");
  assert.equal(roomOptions.onConnected !== undefined, true);
}
{
  const events = [];
  const fake = fakeCollaboration();
  const collaboration = createReaderCollaboration({
    slug: "example",
    fetcher: async () => ({ ok: true, json: async () => ({ created_at: "first", role: "editor" }) }),
    openRoom: () => ({ send: () => {}, sendLive: () => ({ ok: true }), close: () => {} }),
    collab: fake.module,
    getCanEdit: () => true,
    onState: () => events.push("state"),
    onPeers: () => events.push("peers"),
    onAwareness: () => events.push("awareness"),
  });
  collaboration.start({ created_at: "first", role: "editor" });
  const options = fake.session.joinOptions;
  options.onState({ pending: 0 });
  options.onPeers(2);
  assert.deepEqual(events, ["state", "peers"]);
  collaboration.close();
  options.onState({ pending: 1 });
  options.onPeers(3);
  assert.deepEqual(events, ["state", "peers"], "a session that outlives its owner updates nothing");
}

// Metadata is checked after disconnect, but a failed check while down is an
// outage: it does not claim the session is connected or schedule retries.
{
  const timers = [];
  const fake = fakeCollaboration();
  let roomOptions;
  const collaboration = createReaderCollaboration({
    slug: "example", fetcher: async () => { throw new Error("offline"); },
    getCanEdit: () => true,
    openRoom: (_slug, options) => {
      roomOptions = options;
      return { send: () => {}, sendLive: () => ({ ok: true }), close: () => {} };
    },
    collab: fake.module,
    retryMs: 1,
    setTimer: (fn) => { const id = timers.length + 1; timers.push({ id, fn, cleared: false }); return id; },
    clearTimer: (id) => { const timer = timers.find((item) => item.id === id); if (timer) timer.cleared = true; },
  });
  collaboration.start({ created_at: "first", role: "editor" });
  await roomOptions.onConnected(false);
  assert.equal(timers.length, 0, "metadata outage while down schedules no reconnect retry");
  assert.equal(collaboration.syncStatus().opensSent, 0, "metadata check while down sends no doc-open");
  await roomOptions.onConnected(true);
  assert.equal(timers.length, 1, "a live connection metadata failure keeps its retry");
  collaboration.close();
  assert.equal(timers.length, 1, "metadata failure schedules one retry");
  assert.equal(timers[0].cleared, true, "teardown clears metadata retry");

  let now = 0;
  const chat = createPendingChat({
    createId: () => "chat-1", setTimer: (fn, ms) => { const id = ++now; timers.push({ id, fn, ms }); return id; },
    clearTimer: (id) => { const timer = timers.find((item) => item.id === id); if (timer) timer.cleared = true; },
    send: () => ({ ok: true }),
  });
  const timed = chat.send("hello");
  timers.at(-1).fn();
  assert.equal(await timed, false, "chat acknowledgement timeout settles the send");
  const result = chat.send("teardown");
  chat.dispose();
  assert.equal(await result, false, "teardown settles pending chat");
  assert.equal(timers[0].cleared, true, "teardown clears the chat timer");
}

// Reader's share of the preview lock. The target is driven on its own in
// tests/unit/preview-target.mjs; what is checked here is what Reader adds
// around it: the eye refuses a file that cannot render alone, a lock opens the
// split layout when the source is shown alone, and treeNow names the file the
// target draws.
{
  const texts = {
    'thesis.tex': '\\documentclass{book}\n\\input{chapters/intro}',
    'chapters/intro.tex': 'Introduction',
    'appendix.tex': '\\documentclass{article}',
    'refs.bib': '@book{a}',
  };
  const files = Object.keys(texts).map(path => ({ id: path, path, kind: 'text' }));
  files.push({ id: 'logo.png', path: 'logo.png', kind: 'asset' });
  let openFile = "refs.bib";
  const painted = createPainted();
  const target = createPreviewTarget({
    texts: () => texts,
    formatOf: (path) => (path.endsWith(".tex") ? "latex" : ""),
    open: () => ({
      textPath: files.find((file) => file.id === openFile && file.kind === "text")?.path || "",
      hasFile: Boolean(openFile),
    }),
    lockedPath: () => files.find((file) => file.id === target.state.lockedFile)?.path || "",
    painted: () => painted,
  });

  target.update();
  assert.equal(target.state.alone.has("appendix.tex"), true);
  assert.equal(target.state.alone.has("chapters/intro.tex"), false);
  assert.equal(target.state.alone.has("logo.png"), false);

  target.lock("appendix.tex");
  assert.equal(target.state.lockedFile, "appendix.tex");
  assert.equal(target.state.path, "appendix.tex");

  openFile = "chapters/intro.tex";
  target.update();
  assert.equal(target.state.path, "appendix.tex", "the lock holds while the source moves");
  target.unlock();
  assert.equal(target.state.lockedFile, "");
  assert.equal(target.state.path, "thesis.tex", "unlocking returns to following the open file");
}
console.log("reader-races: preview eligibility, locking and following the source passed");

// Main and secondary previews never expose the retired rendering store.
assert.doesNotMatch(reader, /createRenderingStore|holdRendering|\/renderings\//);

// View dispatches preview, local execution and layout commands at every width.
{
  const commands = [];
  const ctx = context({
    lockPreview: id => commands.push(`lock:${id}`), unlockPreview: () => commands.push('unlock'), openFile: 'paper.tex', shownOpenId: 'paper.tex',
    setLatexOutput: mode => commands.push(`latex-${mode}`),
    chose: value => commands.push(value),
  });
  vm.runInContext(body('  function chooseViewCommand(value)', '  // The File menu.'), ctx);
  vm.runInContext('chooseViewCommand("lock-preview"); chooseViewCommand("unlock-preview"); chooseViewCommand("layout-split")', ctx);
  assert.deepEqual(commands, ['lock:paper.tex','unlock','layout-split']);
  vm.runInContext('chooseViewCommand("preview-latex-html"); chooseViewCommand("preview-latex-pdf")', ctx);
  assert.deepEqual(commands.slice(-2), ['latex-html', 'latex-pdf']);
  const menusSource = englishSource(readFileSync(new URL("../../src/components/reader/Menus.svelte", import.meta.url), "utf8"));
  const menuBody = (start, end) => {
    const from = menusSource.indexOf(start);
    assert.notEqual(from, -1, `Menus snippet not found: ${start}`);
    const to = menusSource.indexOf(end, from);
    assert.notEqual(to, -1, `Menus snippet boundary not found: ${end}`);
    return menusSource.slice(from, to);
  };
  const view = menuBody('{#snippet viewItems()}', '{/snippet}');
  const file = menuBody('{#snippet fileItems()}', '{/snippet}');
  assert.match(view, /labelOf\("lock-preview"\)/);
  assert.match(view, /labelOf\("unlock-preview"\)/);
  assert.match(view, /@render previewItems\(\)/);
  // Running code is the top bar's switch, not a View menu item.
  assert.doesNotMatch(view, /local-execution/);
  assert.doesNotMatch(reader, /preview-quarto|preview-calepin|preview-markdown|preview-typst"/);
  assert.doesNotMatch(file, /preview-/);
  // Settings and Compile now live under File; there is no Tools menu left.
  assert.match(file, /value="settings"/);
  assert.match(file, /value="compile"/);
  assert.doesNotMatch(reader, /label="Tools"/);
  assert.match(menusSource, /<MenubarMenu id="file" label="File"/);
  assert.match(menusSource, /<MenubarMenu id="edit" label="Edit"/);
  assert.match(menusSource, /<MenubarMenu id="view" label="View"/);
}
console.log('reader-races: View menu exposes explicit preview controls at every width');

// Restoring replaces every file in the project, so what it discards has to be
// what the reader was shown. A write that lands while the dialog is open --
// a collaborator's edit, or this reader in another tab -- must be confirmed
// again rather than quietly thrown away.
{
  // Reader reads the signature and hands it over, so the check drives the
  // timeline the same way: what a confirmation is worth depends on the
  // project it was given, not on what a session says a moment later.
  const posted = [];
  let allowed = true;
  const timeline = createTimeline({
    slug: "doc",
    key: "",
    canEdit: () => allowed,
    history: { loadPage: async () => ({ labels: [], next: null }) },
    fetcher: async (url, options) => {
      posted.push({ url, body: options.body });
      return { ok: true, json: async () => ({}) };
    },
    problem: (message) => assert.fail(message),
  });
  const asShown = JSON.stringify({ main: "main.md", texts: { "main.md": "as confirmed" }, files: {} });
  const moved = JSON.stringify({ main: "main.md", texts: { "main.md": "somebody else typed" }, files: {} });

  // The frontier is the caller's to read and hand over (`Reader.svelte`
  // reads it from the live Loro session); `ask` and `confirm` only carry it.
  timeline.ask("sha-one", asShown, "frontier-as-shown");
  assert.equal(timeline.state.restoring, true);
  await timeline.confirm(moved, "frontier-moved");
  assert.equal(posted.length, 0, "a project that moved is not restored over without a second look");
  assert.equal(timeline.state.restoreMoved, true, "and the dialog says so");
  assert.equal(timeline.state.restoring, true, "and stays open");

  allowed = false;
  await timeline.confirm(moved, "frontier-moved");
  assert.equal(posted.length, 0, "a permission change while the dialog is open prevents sending the restore");
  allowed = true;
  await timeline.confirm(moved, "frontier-moved");
  assert.equal(posted.length, 1, "confirming against what is now on the screen restores");
  const body = JSON.parse(posted[0].body);
  assert.equal(body.sha, "sha-one");
  // §7.1: a restore is refused unless `expected_frontier` equals the head
  // frontier, so the server can tell a concurrent edit nobody here has seen
  // from the moment this browser is actually asking to replace. The dialog
  // reasked once the project moved, so this is the frontier of the project
  // the reader actually confirmed against -- the second reading, not the
  // first.
  assert.equal(body.expected_frontier, "frontier-moved", "the restore names the frontier it was confirmed against");
  assert.equal(timeline.state.restoring, false);
  assert.equal(timeline.state.restoreMoved, false);

  // A reader who cannot edit cannot restore, whatever reaches the action.
  const readOnly = createTimeline({ slug: "doc", fetcher: () => assert.fail("a reader must not restore") });
  readOnly.ask("sha-one", asShown, "frontier-as-shown");
  assert.equal(readOnly.state.restoring, false);
  await readOnly.confirm(asShown, "frontier-as-shown");
}
console.log('reader-races: a restore is confirmed against the project it will replace');

// A file whose source has not changed comes back from memory: no second
// compile, one delivery of the page. A changed source, a manual render and a
// switch to another entry each behave as the design says.
{
  let compiles = 0;
  const texts = { "a.typ": "alpha", "b.typ": "beta" };
  const trees = { current: "a.typ" };
  const harness = preview({
    facts: { format: "typst", everPainted: true },
    tree: () => ({ main: trees.current, texts: { ...texts }, digests: {} }),
    snapshotDigest: async (tree) => `digest:${tree.main}:${tree.texts[tree.main]}`,
    renderers: {
      formatOf: () => "typst", previewFormatOf: () => "typst",
      producesPdf: () => true,
      render: async () => { compiles++; return { pdf: new Uint8Array([1, 2, 3]), ok: true, diagnostics: [] }; },
      failurePage: async () => "<p>failure</p>",
    },
  });
  const run = async () => { await harness.paint(); };

  await run();
  assert.equal(compiles, 1, "the first render compiles");
  assert.equal(harness.published.length, 1);

  await run();
  assert.equal(compiles, 1, "an unchanged source is not compiled again");
  assert.equal(harness.published.length, 2, "the held page is delivered once");
  assert.equal(harness.publishedSources[1], harness.facts.source, "verified unchanged cached content retains the captured source generation");
  assert.deepEqual([...harness.published[1].bytes], [1, 2, 3]);
  assert.notEqual(harness.published[1].bytes.buffer, harness.published[0].bytes.buffer, "each delivery has its own buffer");

  texts["a.typ"] = "alpha two";
  await run();
  assert.equal(compiles, 2, "a changed source compiles again");

  await harness.compileNow();
  assert.equal(compiles, 3, "a manual render always compiles");

  // A, B, A: the second visit to A is served from memory.
  trees.current = "b.typ";
  await run();
  assert.equal(compiles, 4, "B compiles the first time");
  trees.current = "a.typ";
  await run();
  assert.equal(compiles, 4, "A comes back without a compile");
}
console.log("reader-races: an unchanged file is painted from memory");

// A queued manual compile keeps the text and figures from the click, even
// when another manual compile or a fresh automatic preview arrives first.
for (const manualInputs of [["B"], ["B", "C"]]) {
  const main = "paper.tex";
  const texts = { [main]: "A" };
  const digests = { "figure.png": "figure-A" };
  const latest = manualInputs.length === 1 ? "C" : "D";
  const expected = ["A", ...manualInputs, latest];
  const calls = [];
  const gates = new Map(expected.map((text) => [text, deferred()]));
  const harness = preview({
    facts: { format: "latex", everPainted: true, latexOutput: "html", latexContinuous: true },
    tree: () => ({ main, texts, digests }),
    renderers: {
      previewFormatOf: () => "latex", producesPdf: () => true,
      render: async (tree, _title, options) => {
        const text = tree.texts[main];
        calls.push({ text, figure: tree.digests["figure.png"], manual: !!options.manual });
        await gates.get(text).promise;
        return { html: `<p>${text}</p>`, compiledTree: tree, diagnostics: [] };
      },
    },
  });
  const editTo = (text) => {
    texts[main] = text;
    digests["figure.png"] = `figure-${text}`;
    harness.facts.source++;
  };
  const running = harness.paint();
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(({ text }) => text), ["A"]);
  const manuals = manualInputs.map((text) => {
    editTo(text);
    return harness.compileNow();
  });
  editTo(latest);
  await harness.paint();
  assert.deepEqual(calls.map(({ text }) => text), ["A"], "the active preview still owns the renderer");

  gates.get("A").resolve();
  await running;
  for (const [index, text] of manualInputs.entries()) {
    await new Promise(setImmediate);
    assert.deepEqual(calls[index + 1], { text, figure: `figure-${text}`, manual: true });
    gates.get(text).resolve();
    await manuals[index];
    assert.deepEqual(harness.published.map(({ html }) => html), ["<p>A</p>"], "obsolete manual results cannot paint");
    assert.deepEqual(harness.remembered.map(({ page }) => page.html), ["<p>A</p>"], "obsolete manual results cannot replace the retained page");
  }
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(({ text }) => text), expected);
  assert.deepEqual(calls.at(-1), { text: latest, figure: `figure-${latest}`, manual: false });
  gates.get(latest).resolve();
  await new Promise(setImmediate);
  assert.deepEqual(harness.published.map(({ html }) => html), ["<p>A</p>", `<p>${latest}</p>`]);
}

// Automatic LaTeX output can survive a bookkeeping generation change only
// while the verified generation and frame still belong to the render.
for (const [change, advance] of [
  ["bookkeeping only", () => {}],
  ["navigation", ({ facts }) => { facts.navigation++; }],
  ["disposal", ({ facts }) => { facts.disposed = true; }],
  ["new source", (harness) => {
    harness.facts.source++;
    harness.tree = () => ({ main: "paper.tex", texts: { "paper.tex": "edited while hashing" }, digests: {} });
  }],
  ["new frame claim", ({ coordinator }) => { coordinator.claim(); }],
]) {
  const compiling = deferred();
  const result = deferred();
  const comparing = deferred();
  const digest = deferred();
  let reads = 0;
  const harness = preview({
    facts: { format: "latex", everPainted: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "same canonical source" }, digests: {} }),
    snapshotDigest: async (tree) => {
      if (++reads === 2) {
        comparing.resolve();
        await digest.promise;
      }
      return tree.texts["paper.tex"];
    },
    renderers: {
      previewFormatOf: () => "latex", producesPdf: () => true,
      render() {
        compiling.resolve();
        return result.promise;
      },
    },
  });
  const pending = harness.paint();
  await compiling.promise;
  harness.facts.source++;
  result.resolve({ pdf: new Uint8Array([1]), diagnostics: [] });
  await comparing.promise;
  assert.equal(harness.state.compiling, true, change);
  advance(harness);
  digest.resolve();
  await pending;
  assert.equal(harness.state.compiling, false, change);

  const accepted = change === "bookkeeping only";
  assert.equal(harness.published.length, Number(accepted), change);
  assert.equal(harness.remembered.length, Number(accepted), change);
  if (!accepted) {
    assert.deepEqual(harness.diagnostics, [], change);
    assert.equal(harness.state.lastLatexResult, null, change);
    assert.equal(harness.coordinator.committed, change === "new frame claim" ? 2 : 0, change);
  } else {
    assert.deepEqual(harness.published[0].bytes, new Uint8Array([1]));
    assert.deepEqual(harness.publishedSources, [harness.facts.source]);
    assert.equal(harness.coordinator.committed, 1);
  }
}

// The local renderer checks permission again after asynchronous preparation.
for (const change of ["source", "bookkeeping", "digest-race", "engine", "consent"]) {
  const finished = deferred();
  const comparing = deferred();
  const liveDigest = deferred();
  let digests = 0;
  let text = "LaTeX";
  let canExecute;
  const harness = preview({
    facts: { format: "latex", everPainted: true, localExecution: true, buildsHere: true, mayEdit: true, suggestOnly: false, desktop: true,
      buildPreferences: { engine: "pdflatex", backend: "local", output: "pdf" } },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": text }, digests: {} }),
    snapshotDigest: async (tree) => {
      if (++digests === 2 && change === "digest-race") {
        comparing.resolve();
        await liveDigest.promise;
      }
      return tree.texts["paper.tex"];
    },
    renderers: {
      previewFormatOf: () => "latex", producesPdf: () => true,
      render: (_tree, _title, options) => {
        canExecute = options.canExecute;
        return finished.promise;
      },
    },
  });
  const compile = harness.compileNow();
  await new Promise(setImmediate);
  assert.equal(canExecute(), true);
  if (change === "source") text = "Edited LaTeX";
  const moved = ["source", "bookkeeping", "digest-race"].includes(change);
  if (moved) harness.facts.source++;
  if (change === "engine") harness.facts.buildPreferences.engine = "xelatex";
  if (change === "consent") harness.facts.localExecution = false;
  assert.equal(canExecute(), moved, `${change} rechecked before local execution`);
  finished.resolve({ pdf: new Uint8Array([1]), diagnostics: [] });
  if (change === "digest-race") {
    await comparing.promise;
    text = "Edited during hashing";
    harness.facts.source++;
    liveDigest.resolve();
  }
  await compile;
  if (change === "bookkeeping") {
    assert.deepEqual(harness.publishedSources, [harness.facts.source]);
    assert.deepEqual(harness.state.lastLatexResult.pdf, new Uint8Array([1]));
  } else {
    assert.deepEqual(harness.published, [], `${change} rejects the manual output`);
    assert.equal(harness.state.lastLatexResult, null);
  }
}

// The reference table is read when the render produces the page, against the
// texts that render compiled, and the page keeps it for a later visit.
{
  const html = '<p><a class="quarto-crossref" href="#fig-a">Figure 1</a></p><div id="fig-a"><span class="caption-label">Figure 1.</span> Caption</div>';
  const seen = [];
  const harness = preview({
    facts: { format: "quarto" },
    tree: () => ({ main: "main.qmd", texts: { "main.qmd": "x" }, digests: {} }),
    onRefs: (table, info) => seen.push({ table, info }),
    renderers: {
      formatOf: () => "quarto", previewFormatOf: () => "quarto",
      producesPdf: () => false,
      render: async () => ({ html, ok: true, diagnostics: [] }),
      failurePage: async () => "",
    },
  });
  const pending = harness.paint();
  await pending;
  assert.equal(harness.remembered.length, 1);
  assert.equal(harness.remembered[0].page.refs.refs.get("fig-a"), "Figure 1");
  assert.equal(seen.at(-1).table, harness.remembered[0].page.refs, "the page shows the table it was given");
  assert.equal(seen.at(-1).info.main, "main.qmd");
}

// A page restored from the store is shown with the table it was read with.
// Its links are not read again against the texts of today, which name fig-b.
{
  const restore = async (record) => {
    const stand = deferred();
    const compile = deferred();
    const seen = [];
    const harness = preview({
      facts: { format: "quarto" },
      tree: () => ({ main: "main.qmd", texts: { "main.qmd": "see \\ref{fig:b}" }, digests: {} }),
      lastPage: () => stand.promise,
      onRefs: (table, info) => seen.push({ table, info }),
      renderers: {
        formatOf: () => "quarto", previewFormatOf: () => "quarto", producesPdf: () => false,
        render: () => compile.promise, failurePage: async () => "",
      },
    });
    const pending = harness.paint();
    await new Promise((r) => setTimeout(r, 0));
    stand.resolve(record);
    await new Promise((r) => setTimeout(r, 0));
    return { harness, seen, compile, pending };
  };
  const stale = '<p><a class="quarto-crossref" href="#fig-b">Figure 9</a></p>';
  {
    const { harness, seen, compile, pending } = await restore({
      kind: "html", html: stale, refs: { refs: [["fig-a", "Figure 1"]], cites: [], commands: [] },
    });
    assert.equal(seen.length, 1);
    assert.deepEqual([...seen[0].table.refs], [["fig-a", "Figure 1"]], "the stored table, not one read from the page against today's texts");
    assert.equal(seen[0].info.main, "main.qmd");
    compile.resolve({ html: "<p>new</p>", ok: true, diagnostics: [] });
    await pending;
    assert.equal(harness.published.length, 2, "and the compile replaces the restored page");
  }
  // A record written before tables were stored has no table, and is read as
  // having no references rather than extracted against the current texts.
  {
    const { seen, compile, pending } = await restore({ kind: "html", html: stale });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].table.refs.size, 0, "an old record gives an empty table");
    assert.equal(seen[0].table.cites.size, 0);
    assert.equal(seen[0].table.commands.size, 0);
    compile.resolve({ html: "<p>new</p>", ok: true, diagnostics: [] });
    await pending;
  }
}

// An empty frame is given the stored page for the file, unless the frame is
// already painted or the compile paints first.
{
  const stored = { kind: "html", html: "<p>old</p>" };
  const make = (extra, values = {}) => {
    const stand = deferred();
    const harness = preview({
      facts: { format: "typst", ...extra },
      tree: () => ({ main: "a.typ", texts: { "a.typ": "alpha" }, digests: {} }),
      lastPage: () => stand.promise,
      frameReady: values.frameReady,
      renderers: {
        formatOf: () => "typst", previewFormatOf: () => "typst",
        producesPdf: () => false,
        render: values.render || (async () => ({ html: "<p>new</p>", ok: true, diagnostics: [] })),
        failurePage: async () => "",
      },
    });
    return { harness, stand };
  };

  // The stored page arrives while the compile is still running.
  {
    const compile = deferred();
    const { harness, stand } = make({}, { render: () => compile.promise });
    const pending = harness.paint();
    await new Promise((r) => setTimeout(r, 0));
    stand.resolve(stored);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(harness.published, [stored], "an empty frame gets the stored page");
    assert.equal(harness.publishedSources[0], null, "a provisional stored page has no verified source generation");
    compile.resolve({ html: "<p>new</p>", ok: true, diagnostics: [] });
    await pending;
    assert.equal(harness.published.length, 2, "and the compile replaces it");
    assert.equal(harness.publishedSources[1], harness.facts.source, "completed render carries its captured source generation");
    assert.equal(harness.remembered.length, 1, "the finished render is kept once");
    assert.equal(harness.remembered[0].path, "a.typ");
  }
  // A painted frame is left alone.
  {
    const { harness, stand } = make({ everPainted: true });
    stand.resolve(stored);
    await harness.paint();
    assert.deepEqual(harness.published.map((p) => p.html), ["<p>new</p>"], "a painted frame gets no stand-in");
  }
  // The compile paints first, so the late stand-in is dropped.
  {
    const { harness, stand } = make({});
    await harness.paint();
    stand.resolve(stored);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(harness.published.map((p) => p.html), ["<p>new</p>"], "a late stand-in is dropped");
  }
  // Before the frame is ready, a real render can already own its queued page.
  for (const request of ["paint", "compileNow"]) {
    const { harness, stand } = make({}, { frameReady: false });
    await harness[request]();
    assert.equal(harness.facts.everPainted, false);
    assert.deepEqual(harness.published.map((page) => page.html), ["<p>new</p>"]);
    stand.resolve(stored);
    await stand.promise;
    assert.deepEqual(harness.published.map((page) => page.html), ["<p>new</p>"],
      `${request} keeps its committed page queued while the frame is unready`);
  }
}
console.log("reader-races: an empty frame gets the stored page as a stand-in");

// Only ordinary automatic LaTeX HTML previews request a warmed preamble.
{
  const requests = [];
  const harness = preview({
    facts: { format: "latex", latexOutput: "html", buildPreferences: { engine: "pdflatex", backend: "browser", output: "html" } },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    renderers: {
      previewFormatOf: () => "latex", producesPdf: () => true,
      render: async (_source, _title, options) => { requests.push(options); return options.format === "html" ? { ok: true, html: "<p>ok</p>" } : { ok: true, pdf: new Uint8Array([1]) }; },
      failurePage: async () => "",
    },
  });
  await harness.paint();
  assert.equal(requests[0].warmLatexml, true, "automatic LaTeX HTML preview warms the preamble");
  harness.facts.latexOutput = harness.facts.buildPreferences.output = "pdf";
  await harness.paint();
  assert.equal(requests.length, 2, "switching to PDF compiles once");
  assert.equal(requests[1].warmLatexml, undefined);
  harness.facts.latexOutput = harness.facts.buildPreferences.output = "html";
  await harness.paint();
  assert.equal(harness.published.at(-1).kind, "html");
  assert.equal(requests.length, 2, "switching back to HTML reuses the warmed page");
  await harness.compileNow();
  assert.equal(requests.length, 3, "manual preview forces a new compile");
  assert.equal(requests.at(-1).warmLatexml, undefined, "manual render bypasses preamble warming");
}

// TeXyoN tails can finish after the initial page commit, but never after edits.
{
  let tail;
  let requested;
  const pages = [{ width: 100, height: 200 }];
  const harness = preview({
    facts: { format: "latex", viewerPage: 3, buildPreferences: { engine: "texyon", backend: "browser", output: "pdf" } },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": "x" }, digests: {} }),
    renderers: {
      previewFormatOf: () => "latex", producesPdf: () => true,
      render: async (_source, _title, options) => {
        requested = options;
        tail = options.texyonPreview?.onTail;
        return options.manual ? { ok: true, pdf: new Uint8Array([1]), diagnostics: [] }
          : { ok: true, texyonPages: pages, diagnostics: [] };
      },
      failurePage: async () => "",
    },
  });
  await harness.paint();
  assert.deepEqual(requested.texyonPreview.viewport, [2, 3]);
  assert.equal(harness.published[0].kind, "texyon");
  assert.equal(harness.remembered.length, 0);
  tail(pages);
  assert.equal(harness.published.length, 2, "tail publishes after initial commit");
  const failedTail = { ok: false, diagnostics: [{ severity: "error", message: "Undefined command on page four", file: "paper.tex", line: 40 }], log: "tail failed" };
  tail([], failedTail);
  assert.equal(harness.state.failure, true, "tail error replaces initial success");
  assert.equal(harness.state.lastLatexResult.log, "tail failed");
  assert.equal(harness.diagnostics.at(-1).diagnostics[0].message, failedTail.diagnostics[0].message);
  assert.equal(harness.published.length, 2, "worker failure preserves existing pages");
  harness.facts.source++;
  tail(pages, { ok: true, diagnostics: [], log: "" });
  assert.equal(harness.state.failure, true, "stale tail cannot clear failure");
  assert.equal(harness.published.length, 2, "edit rejects the old tail");
  await harness.compileNow();
  assert.equal(requested.texyonPreview, undefined, "manual compile requests a PDF");
  assert.equal(harness.published.at(-1).kind, "pdf");
}

// A full compile already pending cannot replace a newer transient prose page.
{
  let text = "\\begin{document}\n\nHello world.\n\n\\end{document}";
  const pending = deferred();
  const started = deferred();
  const harness = preview({
    facts: { format: "latex", latexOutput: "html", latexContinuous: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": text }, digests: {} }),
    renderers: {
      producesPdf: () => true,
      previewFormatOf: () => "latex",
      render: async () => {
        if (text.includes("Hello world.")) return { html: '<p class="ltx_p" data-sourcepos="0:3:1-0:3:12">Hello world.</p>', sources: ['paper.tex'], ok: true };
        started.resolve();
        return pending.promise;
      },
    },
  });
  await harness.paint();
  text = text.replace("world", "friend");
  harness.facts.source++;
  const painting = harness.paint();
  await started.promise;
  text = text.replace("friend", "reader");
  harness.facts.source++;
  assert.equal(harness.render.patchProse(), true);
  const transient = harness.published.at(-1);
  assert.match(transient.html, /Hello reader/);
  assert.equal(harness.remembered.length, 1);
  pending.resolve({ html: '<p class="ltx_p">Hello friend.</p>', ok: true });
  await painting;
  assert.equal(harness.published.at(-1), transient);
  assert.equal(harness.remembered.length, 1);
}

// Failed reconciliation removes provisional edits without caching them.
for (const failure of ["html", "empty", "throw"]) {
  let text = "\\begin{document}\n\nHello world.\n\n\\end{document}";
  let calls = 0;
  let exportIdentity = "";
  const compiled = '<p class="ltx_p" data-sourcepos="0:3:1-0:3:12">Hello world.</p>';
  const harness = preview({
    facts: { format: "latex", latexOutput: "html", latexContinuous: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": text }, digests: {} }),
    onRendered: (identity) => { exportIdentity = identity; },
    renderers: {
      producesPdf: () => true, previewFormatOf: () => "latex",
      render: async () => {
        if (++calls === 1) return { ok: true, html: compiled, sources: ["paper.tex"] };
        if (failure === "throw") throw new Error("compile failed");
        return { ok: false, ...(failure === "html" ? { html: "failed output" } : {}) };
      },
    },
  });
  await harness.paint();
  assert.ok(exportIdentity);
  text = text.replace("world", "friend");
  harness.facts.source++;
  assert.equal(harness.render.patchProse(), true);
  assert.equal(exportIdentity, "", "provisional edits invalidate export");
  text = text.replace("friend", "world");
  harness.facts.source++;
  assert.equal(harness.render.patchProse(), false);
  assert.equal(exportIdentity, "", "undo before reconciliation cannot export provisional HTML");
  text = text.replace("world", "friend");
  harness.facts.source++;
  await harness.paint();
  assert.equal(harness.published.at(-1).html, compiled, failure);
  assert.equal(harness.remembered.length, 1);
  text = text.replace("friend", "world");
  harness.facts.source++;
  await harness.paint();
  assert.equal(harness.published.at(-1).html, compiled);
  assert.ok(exportIdentity, "undo restores verified export identity");
}

// An accepted intermediate compile becomes the baseline for later failures.
{
  let text = "\\begin{document}\n\nHello world.\n\n\\end{document}";
  let calls = 0;
  let exportIdentity;
  const pending = deferred();
  const started = deferred();
  const page = (word) => `<p class="ltx_p" data-sourcepos="0:3:1-0:3:12">Hello ${word}.</p>`;
  const harness = preview({
    facts: { format: "latex", latexOutput: "html", latexContinuous: true },
    tree: () => ({ main: "paper.tex", texts: { "paper.tex": text }, digests: {} }),
    onRendered: (identity) => { exportIdentity = identity; },
    renderers: {
      producesPdf: () => true, previewFormatOf: () => "latex",
      render: async () => {
        if (++calls === 1) return { ok: true, html: page("world"), sources: ["paper.tex"] };
        if (calls === 2) { started.resolve(); return pending.promise; }
        return { ok: false };
      },
    },
  });
  await harness.paint();
  text = text.replace("world", "friend");
  harness.facts.source++;
  const painting = harness.paint();
  await started.promise;
  text = text.replace("friend", "reader");
  harness.facts.source++;
  pending.resolve({ ok: true, html: page("friend"), sources: ["paper.tex"] });
  await painting;
  const verifiedIdentity = exportIdentity;
  assert.equal(harness.published.at(-1).html, page("friend"));
  assert.equal(harness.render.patchProse(), true);
  assert.equal(exportIdentity, "");
  await harness.paint();
  assert.equal(harness.published.at(-1).html, page("friend"));
  assert.equal(exportIdentity, verifiedIdentity);
  assert.equal(harness.remembered.length, 2);
}
