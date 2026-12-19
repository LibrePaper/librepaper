// LaTeX, compiled in this browser.
//
// This controller owns exactly
// one module worker running the browser engine, speaks the worker message protocol to it,
// and runs browser Biber when needed. `latex/jobs.js` gives every compile its identity, `latex/
// bibliography.js` reads the real aux/bcf/log a pass produced rather than
// guessing from source text, and `latex/status.js` is the store the reader's
// badge subscribes to.
//
// Three rules from the spec shape almost every decision below:
//
//   - A document that does not compile is an ordinary state of an editor, not
//     an error of this module's. `compile()` resolves with `ok: false` and a
//     `failure`; it rejects only for a job that was canceled or superseded.
//   - A result carries its `job` back unchanged, and a result whose
//     generation is older than the newest one already resolved must never
//     become `status().lastResult` -- an edit made and then undone within a
//     debounce window must not flicker the preview backwards.
//   - Browser Biber failures are reported immediately and are never retried
//     through another backend.
//
// `latex/worker.js` is loaded through a constructor tests can replace.
// `_testing.inject` is how `latex-controller.mjs` supplies fakes; see its doc
// comment below. `latex/engine.js`
// is different: it is a small, dependency-free module, so it is imported
// statically like any ordinary dependency.

import { dirname, resolvePath } from "./completion/paths.js";
import * as jobsMod from "./latex/jobs.js";
import * as bibliography from "./latex/bibliography.js";
import * as statusStore from "./latex/status.js";
import * as logMod from "./latex/log.js";
import * as engineMod from "./latex/engine.js";
import { snapshotDigest } from "./projection-digest.js";
import { maybeBytes as toBytes } from "./bytes.js";
import { named } from "./latex/errors.js";
import { m } from "./paraglide/messages.js";
import { authenticatedRelease } from "./latex/release-auth.js";

/// The preview waits for the source to be quiet for `debounce()`: the last
/// completed compile pass, clamped to this range. Before any pass has
/// finished, the longest wait applies.
export const DEBOUNCE_MIN = 300;
export const DEBOUNCE_MAX = 1500;

/// Two time limits and the bounded pass count SPEC "Browser compilation
/// controller" asks for. `STEP_MS` is the longest one step (a worker call such
/// as `stage`, `tex`, a bibliography or makeindex run, or one awaited
/// operation) may take without finishing or reporting progress; it catches a
/// wedged worker. `DEADLINE_MS` is the ceiling for the whole job, so a long
/// book that needs several healthy passes is not cut off by the step limit.
/// Exceeding either is reported as `failure.kind: "timeout"`.
export const STEP_MS = 240_000;
export const DEADLINE_MS = 1_200_000;
export const MAX_PASSES = 8;
/// How long a compile waits for a cancelled compile's calls to finish before
/// it gives up on the warm worker.
const ORPHAN_GRACE_MS = 15_000;

let base = "";

// Swappable seams. Production leaves every one of these at its default; only
// `_testing.inject` (used by `latex-controller.mjs`) ever changes them, which
// is what lets this file's own logic run under Node with no worker, no
// network and no real local app anywhere in reach.
let WorkerClass = typeof Worker !== "undefined" ? Worker : null;
let biberOverride;
let biberModule;
let bibliographyIdentityOverride;
let snapshotDigestOverride;
let resourcesOverride;
let fetchImpl = (input, init) => fetch(input, init);
let nowImpl = () => Date.now();
let deadlineMs = DEADLINE_MS;
let stepMs = STEP_MS;

let release = null;
let releasePromise = null;

let currentProject = null;
let currentSettings = { engine: "auto" };

// The live worker and its RPC bookkeeping. `configuredRelease` is the
// release id the worker last accepted a `configure` for; a different release
// on the next compile retires it rather than reusing a mismatched engine.
let worker = null;
let configuredRelease = null;
let nextCallId = 1;
const pendingCalls = new Map(); // id -> {resolve, reject, timer, orphan}
// Resolvers of callers waiting for every orphaned call to be answered.
let orphanWaiters = [];

// One job runs at a time. Previews merge into the newest queued tree, exact
// callers keep their own queue entries, and TeXyoN full builds keep their
// captured trees in order. `jobGeneration`
// is the "monotonically increasing local generation" section "Project
// configuration and identity" asks every Job to carry; it advances exactly
// once per job that actually starts, which is also the only thing compared
// to decide whether a result may become `status().lastResult`.
let running = false;
const queued = []; // { tree, manual, exact, steps, waiting: [], failing: [] }[]
let activeToken = null; // { cancelled: boolean } for the job currently running
let activeCallbacks = null; // { waiting, failing } for that same job
let jobGeneration = 0;
let newestResolvedGeneration = -1;
// Wall time of the most recent compile pass that resolved, or null before one has.
let lastPassMs = null;

// Bibliography state persists for the whole session; `bibCache` is keyed by
// `bibliography.identity()`'s hash,
// so a citation, database or style change simply misses it rather than
// needing an explicit invalidation path.
const bibCache = new Map(); // identity -> BiberResult
let lastStaged = null; // { project, main, inputs, bibIdentity, generated }

/// Routing decisions, on the console, when `localStorage["librepaper-latex-debug"]`
/// is set: the one way to see why a compile went where it went without a
/// debugger attached to a worker.
function trace(...words) {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem("librepaper-latex-debug")) console.debug("latex:", ...words);
  } catch {
    /* storage refused: nothing to trace to */
  }
}

/// The mirror base as an absolute URL, which is what every backend that
/// fetches from the mirror resolves relative paths against.
function absoluteBase() {
  return typeof location !== "undefined" ? new URL(base, location.href).href : base;
}

class WorkerDied extends Error {
  constructor(message) {
    super(message);
    this.name = "WorkerDied";
  }
}

function supersededError() {
  return named("Superseded", "Superseded");
}

/// Points this module at the pinned release directory (`<mirror>latex/<id>/`)
/// advertised by `/api/config`. The browser never picks a release.
export function at(url) {
  if (url && url !== base) {
    base = url.endsWith("/") ? url : url + "/";
    release = null;
    releasePromise = null;
    retireWorker();
  }
  return base;
}

function retireWorker() {
  if (worker) {
    try {
      worker.terminate();
    } catch {
      /* already gone */
    }
  }
  worker = null;
  configuredRelease = null;
  for (const [, call] of pendingCalls) {
    clearTimeout(call.timer);
    call.reject(supersededError());
  }
  pendingCalls.clear();
  settleOrphanWaiters();
}

function hasOrphans() {
  for (const [, call] of pendingCalls) if (call.orphan) return true;
  return false;
}

/// Resolves the callers of `noOrphans` once no orphaned call is pending. A
/// reply, a fired deadline timer, a retired worker and a dead worker all end
/// with this check.
function settleOrphanWaiters() {
  if (!orphanWaiters.length || hasOrphans()) return;
  const waiters = orphanWaiters;
  orphanWaiters = [];
  for (const resolve of waiters) resolve();
}

/// Resolves when no orphaned call is left on the worker: immediately when
/// there is none, otherwise when the last orphan is answered, times out
/// (which retires the worker) or the worker dies.
function noOrphans() {
  if (!hasOrphans()) return Promise.resolve();
  return new Promise((resolve) => orphanWaiters.push(resolve));
}

async function loadRelease() {
  if (release) return release;
  if (!releasePromise) {
    const requestedBase = base;
    let pending;
    pending = fetchImpl(absoluteBase() + "release.json").then(async (response) => {
      if (!response.ok) throw new Error(`no LaTeX release at ${base} (${response.status})`);
      const data = await authenticatedRelease(response);
      if (data.format !== 2) {
        throw new Error(`this LaTeX release is format ${data.format ?? "unknown"}, but this build only speaks format 2; rebuild the mirror with make mirror in wasm-latex`);
      }
      // A request abandoned by a timeout or mirror switch must not repopulate
      // the cache for the newer request.
      if (releasePromise === pending && base === requestedBase) release = data;
      return data;
    });
    releasePromise = pending;
  }
  const pending = releasePromise;
  try {
    return await pending;
  } finally {
    // A failed fetch must not poison the module: the next compile tries
    // again rather than repeating a network error forever from cache.
    if (!release && releasePromise === pending) releasePromise = null;
  }
}

/// Starts the PDF engine's downloads before the first compile: the release,
/// then the engine files, bundle index and core bundle together. Never rejects.
export async function warm() {
  if (!base || currentSettings.engine === "texyon") return;
  try {
    const entry = await loadRelease();
    const resources = await getResources();
    const kinds = currentSettings.engine === "xelatex" ? ["xetex", "dvipdfm"] : ["pdftex"];
    await resources?.warmRelease?.(entry, absoluteBase(), kinds);
  } catch { /* best effort: a compile fetches what it needs */ }
}

function timeoutError(what = "the compile") {
  return named("WorkerTimeout", `${what} exceeded its time budget`);
}

function remaining(deadlineAt) {
  return Math.max(0, deadlineAt - nowImpl());
}

function withinDeadline(promise, deadlineAt, what, onTimeout, signal) {
  const work = Promise.resolve(promise);
  // When the budget is already gone, the caller still owns this operation;
  // consume its eventual rejection even though the job stops waiting now.
  work.catch(() => {});
  if (signal?.aborted) return Promise.reject(supersededError());
  const ms = Math.min(stepMs, remaining(deadlineAt));
  if (!ms) {
    onTimeout?.();
    return Promise.reject(timeoutError(what));
  }
  let timer;
  let abort;
  const races = [
    work,
    new Promise((_, reject) => { timer = setTimeout(() => { onTimeout?.(); reject(timeoutError(what)); }, ms); }),
  ];
  if (signal) races.push(new Promise((_, reject) => {
    abort = () => reject(supersededError());
    signal.addEventListener("abort", abort, { once: true });
  }));
  return Promise.race(races).finally(() => {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  });
}

function deadlineCall(target, cmd, payload, deadlineAt, token) {
  const ms = Math.min(stepMs, remaining(deadlineAt));
  if (!ms) return Promise.reject(timeoutError(`worker ${cmd}`));
  return call(target, cmd, payload, { timeoutMs: ms, token, deadlineAt });
}

async function makeJobWithinDeadline({ tree, generation, engine, release, deadlineAt, signal }) {
  if (signal?.aborted) throw supersededError();
  if (!remaining(deadlineAt)) throw timeoutError("document digest");
  const inputs = await withinDeadline((snapshotDigestOverride || snapshotDigest)(tree), deadlineAt, "document digest", undefined, signal);
  if (signal?.aborted) throw supersededError();
  if (!remaining(deadlineAt)) throw timeoutError("job identity");
  const job = await withinDeadline(
    jobsMod.makeJob({ project: currentProject, generation, tree, inputs, engine, release }),
    deadlineAt,
    "job identity",
    undefined,
    signal,
  );
  return { inputs, job };
}

/// Called by the reader when a document opens. Resets the queue, the
/// session route and every per-project cache when the project itself
/// changes; a settings-only reconfigure of the same project is `setSettings`.
/** @param {{project?: string|null, settings?: object}} [options] */
export function configure({ project, settings: nextSettings } = {}) {
  const changedProject = project !== currentProject;
  const next = normalizeSettings(nextSettings);
  const changedEngine = next.engine !== currentSettings.engine;
  if (changedProject || changedEngine) {
    cancel();
    if (next.engine === "texyon") retireWorker();
  }
  currentProject = project;
  currentSettings = next;
  delete currentSettings.release;
  if (changedProject) {
    jobGeneration = 0;
    newestResolvedGeneration = -1;
    bibCache.clear();
    texyonHelpers.clear();
    lastStaged = null;
  }
  statusStore.set({
    phase: "idle",
    engine: currentSettings.engine === "auto" ? null : currentSettings.engine,
    release: null,
  });
}

/// Gives a LaTeX session to a document that has none. Documents converted to
/// LaTeX only for export (Org, for one) never call `configure`, so their PDF
/// request would be rejected. An already configured project is left alone:
/// `configure` with another project cancels the running compile.
/** @param {string} project */
export function ensureProject(project) {
  if (currentProject || typeof project !== "string" || !project) return;
  configure({ project, settings: currentSettings });
}

export function settings() {
  return currentSettings;
}

function normalizeSettings(next = {}) {
  const backend = ["auto", "browser", "local"].includes(next.backend) ? next.backend : "auto";
  const tool = typeof next.tool === "string" && next.tool ? next.tool : "tex";
  const engine = ["auto", "pdflatex", "xelatex", "lualatex", "texyon"].includes(next.engine) ? next.engine : "auto";
  return { engine, backend, tool, output: next.output || "html", options: next.options && typeof next.options === "object" ? { ...next.options } : {} };
}

/// Selects which engine to warm for the preview without disturbing builds.
export function setPreviewOutput(output) {
  currentSettings = { ...currentSettings, output };
}

/// An engine change clears the bibliography cache and starts a fresh routing
/// session rather than trying to reconcile artifacts across toolchains.
export function setSettings(next) {
  currentSettings = normalizeSettings({ ...currentSettings, ...next });
  delete currentSettings.release;
  bibCache.clear();
  texyonHelpers.clear();
  lastStaged = null;
  cancel();
  statusStore.set({
    route: "browser",
    engine: currentSettings.engine === "auto" ? null : currentSettings.engine,
    release: null,
  });
}

// --- Engine selection -------------------------------------------------------
//
// Section 2.3's algorithm now lives in `latex/engine.js` (package B1); this
// is a one-line delegation. `engine.js` is a pure, dependency-free module
// (no imports of its own), so importing it statically here carries none of
// the "must load before the file exists" risk the worker/local/resources
// modules do -- it is safe to load unconditionally.
export function resolveEngine(tree, settingsArg = currentSettings) {
  return engineMod.resolveEngine(tree, settingsArg);
}

// --- The worker RPC (section 2.4) ------------------------------------------

/// "amsmath, 1.2 MB" -- the one place a byte count is put in front of a
/// reader, so it stays a plain decimal
/// megabyte figure rather than binary units a document author has no reason
/// to know.
function formatBytes(bytes) {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function attachHandlers(target) {
  target.onmessage = (event) => {
    const message = event.data;
    if (!message) return;
    if (message.cmd === "progress") {
      rearmPendingCalls(target);
      statusStore.set({ progress: { done: message.done, total: message.total, scope: message.scope } });
      return;
    }
    if (message.cmd === "downloading") {
      rearmPendingCalls(target);
      // The host's progress indicator reports
      // 'amsmath, 1.2 MB' instead of a stream of file names -- only present
      // once a release ships a bundle index; legacy per-file mode sends
      // `file` alone and stays silent here, as before.
      if (message.bundle) {
        const scope = typeof message.size === "number" ? `${message.bundle}, ${formatBytes(message.size)}` : message.bundle;
        statusStore.set({ progress: { done: 0, total: 0, scope } });
        activeRecorder?.download(scope);
      }
      return;
    }
    const call = pendingCalls.get(message.id);
    if (!call) return;
    pendingCalls.delete(message.id);
    clearTimeout(call.timer);
    // An orphan's caller was rejected when it was orphaned, so settling it
    // again here changes nothing; the reply only frees the worker.
    if (message.failed) call.reject(new Error(message.failed));
    else call.resolve(message);
    settleOrphanWaiters();
  };
  target.onerror = (event) => {
    if (worker !== target) return;
    const error = new WorkerDied(event?.message || m.latex_worker_failed());
    worker = null;
    configuredRelease = null;
    for (const [, call] of pendingCalls) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pendingCalls.clear();
    settleOrphanWaiters();
    try {
      target.terminate();
    } catch {
      /* already gone */
    }
  };
}

/// Arms (or re-arms) the timer of a pending call. The callback is defined
/// once: it retires the worker if it is still the current one and rejects the
/// call as a timeout.
function armCallTimer(id, entry, target, cmd, ms) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    if (!pendingCalls.has(id)) return;
    pendingCalls.delete(id);
    const error = named("WorkerTimeout", `the compiler did not answer ${cmd} within its time budget`);
    if (worker === target) retireWorker();
    entry.reject(error);
    settleOrphanWaiters();
  }, ms);
}

/// A progress or download message proves the worker is alive, so every
/// pending call gets a fresh step allowance, still bounded by its job's
/// ceiling. Orphans and calls made without a deadline keep their timer.
function rearmPendingCalls(target) {
  if (worker !== target) return;
  for (const [id, entry] of pendingCalls) {
    if (entry.orphan || entry.deadlineAt === undefined) continue;
    const ms = Math.min(stepMs, remaining(entry.deadlineAt));
    if (ms > 0) armCallTimer(id, entry, target, entry.cmd, ms);
  }
}

/** @param {any} target @param {string} cmd @param {object} payload @param {{timeoutMs?: number, token?: any, deadlineAt?: number}} [options] */
function call(target, cmd, payload, { timeoutMs = 0, token = null, deadlineAt = undefined } = {}) {
  if (token?.cancelled) return Promise.reject(supersededError());
  return new Promise((resolve, reject) => {
    const id = nextCallId++;
    // An engine that never answers -- a worker wedged inside a synchronous
    // fetch, a pass that loops -- would otherwise hold the queue for ever:
    // the step limit bounds every call (progress messages extend it, the
    // job's ceiling caps it), and a call that outlives it retires the worker
    // so the next compile starts from a clean engine. The timer stays armed
    // when the call is orphaned by `cancel`.
    const entry = { resolve, reject, timer: null, orphan: false, cmd, deadlineAt };
    if (timeoutMs > 0) armCallTimer(id, entry, target, cmd, timeoutMs);
    pendingCalls.set(id, entry);
    try {
      target.postMessage({ id, cmd, ...payload });
    } catch (error) {
      clearTimeout(entry.timer);
      pendingCalls.delete(id);
      reject(error);
    }
  });
}

async function ensureWorker(releaseEntry, deadlineAt, token) {
  // A cancelled job left calls running on the worker. Reusing it before they
  // answer would interleave the two jobs, so wait for them. A warm worker is
  // worth a short wait, not the old job's whole budget: past the grace the
  // worker is retired and this job starts a fresh one.
  if (worker && hasOrphans()) {
    const graceAt = Math.min(deadlineAt, nowImpl() + ORPHAN_GRACE_MS);
    try {
      await withinDeadline(noOrphans(), graceAt, "the previous compile", retireWorker, token.abort.signal);
    } catch (error) {
      if (error?.name !== "WorkerTimeout") throw error;
    }
  }
  if (worker && configuredRelease === releaseEntry.id) return worker;
  if (worker) retireWorker();
  // The literal `new Worker(new URL(..., import.meta.url), { type: "module" })`
  // is what Vite recognises and bundles as a worker of its own; behind a
  // variable it would only copy the file verbatim, and the worker's bare
  // imports would then 404 in production. The injected class is for the
  // checks alone, so it takes the other branch.
  const injected = WorkerClass && (typeof Worker === "undefined" || WorkerClass !== Worker) ? WorkerClass : null;
  if (!injected && typeof Worker === "undefined") throw new Error("no Worker implementation is available");
  const target = injected
    ? new injected(new URL("./latex/worker.js", import.meta.url), { type: "module" })
    : new Worker(new URL("./latex/worker.js", import.meta.url), { type: "module" });
  attachHandlers(target);
  worker = target;
  // The worker resolves every engine and package URL against this, and a
  // The worker receives the pinned release directory URL, so all release
  // paths resolve against the direct mirror rather than an app route.
  await deadlineCall(target, "configure", { base: absoluteBase(), release: releaseEntry }, deadlineAt, token);
  configuredRelease = releaseEntry.id;
  return target;
}

function classifyWorkerError(error, fallbackKind) {
  // "Worker death -> reject the active job (failure.kind='init' result...)"
  // regardless of which command was in flight when it happened.
  return error?.name === "WorkerDied" ? "init" : fallbackKind;
}

// --- Backend seams (browser Biber)
// ----------------------------

async function getResources() {
  if (resourcesOverride !== undefined) return resourcesOverride;
  try {
    return await import("./latex/resources.js");
  } catch {
    return null;
  }
}

// --- Small helpers over trees and worker outputs ----------------------------

function stemOf(main) {
  return String(main || "main.tex").split("/").pop().replace(/\.[^./]+$/, "");
}

/** @param {Record<string, string|Uint8Array|ArrayBuffer>} raw @returns {Record<string, string|Uint8Array>} */
function normalizeOutputs(raw) {
  /** @type {Record<string, string|Uint8Array>} */
  const out = {};
  for (const [path, bytes] of Object.entries(raw || {})) {
    out[path] = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  }
  return out;
}

function fileBytes(tree, path) {
  if (tree?.texts && Object.prototype.hasOwnProperty.call(tree.texts, path)) {
    return new TextEncoder().encode(String(tree.texts[path]));
  }
  if (tree?.assets && Object.prototype.hasOwnProperty.call(tree.assets, path)) {
    return toBytes(tree.assets[path]);
  }
  return null;
}

function pickGenerated(outputs) {
  const generated = {};
  for (const [path, bytes] of Object.entries(outputs)) {
    if (/\.(aux|bbl|ind|toc)$/i.test(path)) generated[path] = bytes;
  }
  return generated;
}

function treePaths(tree) {
  return [...Object.keys(tree?.texts || {}), ...Object.keys(tree?.assets || {})];
}

function baseProvenance(engine, release) {
  return { backend: "browser", bibliography: null, engine, release, tools: {} };
}

function buildResult({ job, attempts, startedAt, ok, pdf = null, synctex = null, log = "", diagnostics = undefined, failure, provenance, timings = null }) {
  return {
    ok,
    pdf: pdf || null,
    synctex: synctex || null,
    log: log || "",
    attempts,
    diagnostics: diagnostics || (log ? logMod.parse(log, { main: "", paths: [] }) : []),
    seconds: (nowImpl() - startedAt) / 1000,
    job,
    provenance,
    failure: failure || null,
    timings: timings || null,
  };
}

/// A timeout after an earlier `tex` pass already produced a PDF. That PDF is
/// the document as of the last finished pass, so show it with a warning
/// instead of throwing it away; only cross-references, citations and the index
/// can be stale. The warning has no file and no line, the shape `log.js` gives
/// a note that belongs to the whole document.
function partialAfterTimeout({ job, attempts, startedAt, pdf, synctex, log, tree, engine, releaseId, bibliographyProvenance, bibliographyTools, timings }) {
  const diagnostics = logMod.parse(log, { main: tree.main, paths: treePaths(tree) });
  diagnostics.push({
    severity: "warning",
    message: m.latex_timeout_partial_pdf(),
    hints: [],
    file: "",
    line: 0,
    column: 0,
    end_line: 0,
    end_column: 0,
  });
  return buildResult({
    timings,
    job,
    attempts,
    startedAt,
    ok: true,
    pdf,
    synctex,
    log,
    diagnostics,
    failure: null,
    provenance: { backend: "browser", bibliography: bibliographyProvenance, engine, release: releaseId, tools: bibliographyTools },
  });
}

/// When the bundle index says a requested `.sty`/`.cls` is absent from the
/// browser mirror, name it instead of the generic compile failure. The
/// suggestion, when the worker found a close name, is for the first file only.
function mirrorAbsentMessage(mirrorAbsent, suggestions = {}) {
  const names = [...new Set(Array.isArray(mirrorAbsent) ? mirrorAbsent : [])];
  if (!names.length) return null;
  const [first] = names;
  const near = suggestions[first];
  if (names.length === 1) {
    return near ? m.latex_mirror_absent_one_near({ name: first, near }) : m.latex_mirror_absent_one({ name: first });
  }
  const more = names.length - 1;
  return near
    ? m.latex_mirror_absent_more_near({ name: first, count: more, near })
    : m.latex_mirror_absent_more({ name: first, count: more });
}

// What this browser cannot do, in the document's own terms.
//
// The engine's error for a document that wants LuaTeX or shell-escape is a
// true statement about a macro and a useless one about the situation:
// "Undefined control sequence" for \\directlua, "-shell-escape" for minted.
// LibrePaper builds LaTeX in the browser and nowhere else, so these are
// permanent limits of this document here, not transient errors -- saying so
// is more use than a control sequence name.
//
// A document that needs LuaTeX is explained by what the release has: without
// LuaTeX in it the limit is permanent; with it, the author's engine choice
// (a setting or a `% !TEX program` line) is what stopped the build. When
// LuaLaTeX itself failed, the document's needs are not the explanation.
function unsupportedReason(source, log, engine, luatexAvailable) {
  if (engine !== "lualatex" && engineMod.needsLuaTeX(source)) {
    return luatexAvailable ? m.latex_unsupported_needs_lualatex() : m.latex_unsupported_luatex();
  }
  if (/shell-escape|\\write18|runsystem\(/i.test(log)) {
    return m.latex_unsupported_shell_escape();
  }
  return "";
}

async function handleBrowserFailure({ job, tree, engine, releaseId, luatexAvailable = false, attempts, startedAt, kind, message, signal, timings = null }) {
  // The failure's own words are the reason; the log is the engine's, from
  // the attempt that just failed, and the diagnostics are read out of it so
  // a missing package or an undefined control sequence lands in the gutter
  // rather than behind a generic sentence. A limit this compiler simply does
  // not have replaces that reason: the engine's complaint is a symptom.
  const lastLog = [...attempts].reverse().find((one) => one.stage === "browser")?.log || "";
  const unsupported = unsupportedReason(tree?.texts?.[tree?.main] ?? "", lastLog, engine, luatexAvailable);
  return buildResult({
    job,
    attempts,
    startedAt,
    ok: false,
    log: lastLog,
    diagnostics: lastLog ? logMod.parse(lastLog, { main: tree.main, paths: treePaths(tree) }) : [],
    failure: {
      kind: unsupported ? "unsupported" : kind,
      message: unsupported || message,
      stage: "browser",
    },
    provenance: baseProvenance(engine, releaseId),
    timings,
  });
}

// --- The compile sequence (SPEC "Browser compilation controller" /
// interfaces.md section 2.8) -------------------------------------------------

// The recorder of the compile now running, so a `downloading` message from the
// worker can reach it. Null between compiles and when the caller keeps no steps.
let activeRecorder = null;

const ENGINE_NAMES = { pdflatex: "pdfLaTeX", xelatex: "XeLaTeX", lualatex: "LuaLaTeX" };

/// Wraps the caller's step recorder (which may be absent). Every step it opens
/// is remembered so that `sweep` can close whatever a return path left running.
function createRecorder(steps) {
  const open = new Set();
  let downloadEntry = null;
  const begin = (spec) => {
    if (!steps) return { replied: false, log: null, logName: null, update() {}, end() {} };
    const handle = steps.begin(spec);
    const entry = {
      replied: false, log: null, logName: null,
      update(detail) { handle.update({ detail }); },
      end(status, options) { open.delete(entry); handle.end(status, options); },
    };
    open.add(entry);
    return entry;
  };
  return {
    begin,
    download(detail) {
      if (!steps) return;
      if (downloadEntry && open.has(downloadEntry)) downloadEntry.update(detail);
      else downloadEntry = begin({ kind: "download", label: m.latex_step_download(), detail });
    },
    endDownload() {
      downloadEntry?.end("done");
      downloadEntry = null;
    },
    /// Ends every step still running. A pass whose TeX run answered is done;
    /// the rest end with `status`.
    sweep(status, reason = undefined) {
      for (const entry of [...open]) {
        if (entry.replied) entry.end("done", { log: entry.log, logName: entry.logName });
        else entry.end(status, reason ? { reason } : {});
      }
      downloadEntry = null;
    },
  };
}

/** @param {{ tree: any, jobGeneration: number, token: any, startedAt: number, steps?: any, signal?: AbortSignal | null, texyonPreview?: import("./latex/texyon.js").TexyonPreview }} job */
async function runCompile({ steps, texyonPreview = undefined, ...args }) {
  const rec = createRecorder(steps);
  activeRecorder = rec;
  try {
    const result = currentSettings.engine === "texyon"
      ? await runTexyon({ ...args, rec, texyonPreview })
      : await runCompileSteps({ ...args, rec });
    rec.sweep(result.ok ? "done" : result.failure?.kind === "timeout" ? "timeout" : "failed");
    return result;
  } catch (error) {
    rec.sweep(error?.name === "Superseded" ? "skipped" : "failed");
    throw error;
  } finally {
    if (activeRecorder === rec) activeRecorder = null;
  }
}

// Load the experimental compiler only when explicitly selected. This keeps
// its npm/WASM dependencies out of sessions using the established engine.
let texyonModulePromise = null;
const texyonHelpers = new Map();

// Only helper-relevant inputs invalidate live-edit results. Full compiles
// always refresh so macros and indirect dependencies are resolved by TeX.
export function texyonHelperInputs(tree) {
  const texts = tree.texts || {};
  const visited = new Set();
  const sources = [];
  const visit = (path) => {
    if (visited.has(path) || typeof texts[path] !== "string") return;
    visited.add(path);
    const source = texts[path].replace(/(?<!\\)%[^\n]*/g, "");
    sources.push(source);
    for (const match of source.matchAll(/\\(input|include|subfile|documentclass|usepackage|RequirePackage|LoadClass)\b(?:\s*\[[^\]]*\])?\s*(?:\{([^}]+)\}|([^\s%{}]+))/g)) {
      const extension = /^(?:documentclass|LoadClass)$/.test(match[1]) ? ".cls"
        : /^(?:usepackage|RequirePackage)$/.test(match[1]) ? ".sty" : ".tex";
      for (const name of (match[2] ?? match[3]).split(",").map(name => name.trim())) {
        const relative = resolvePath(dirname(tree.main), name);
        const local = resolvePath(dirname(path), name);
        const target = [relative, relative + extension, local, local + extension].find(candidate => Object.hasOwn(texts, candidate));
        if (target) visit(target);
      }
    }
  };
  visit(tree.main);
  const source = sources.join("\n").replace(/\\csname\s*(bibliography|addbibresource|printbibliography|makeindex|printindex|index)\s*\\endcsname\b/g, (_, name) => "\\" + name);
  const commands = source.match(/\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite|bibliography|bibliographystyle|addbibresource|printbibliography|index|makeindex|printindex)\*?(?:\s*\[[^\]]*\])*(?:\s*\{[^}]*\})?/g) || [];
  return {
    bibliography: /\\(?:bibliography|addbibresource|printbibliography)\b/.test(source),
    index: /\\(?:makeindex|printindex|index)\b/.test(source),
    identity: JSON.stringify([commands, Object.entries(texts).filter(([path]) => /\.(bib|bst)$/i.test(path))]),
  };
}
async function runTexyon({ tree, jobGeneration: generation, token, startedAt, rec, texyonPreview }) {
  const deadlineAt = startedAt + deadlineMs;
  const checkpoint = () => { if (token.cancelled) throw supersededError(); };
  checkpoint();
  const step = rec.begin({ kind: "engine", label: m.latex_step_engine(), detail: "TeXyoN" });
  statusStore.set({ phase: "compiling", message: m.latex_compiling(), backend: "browser", engine: "texyon" });
  try {
    texyonModulePromise ||= import("./latex/texyon.js");
    const loading = texyonModulePromise;
    // Retiring clears the resident immediately, even if its worker never
    // answers cancellation. Cleanup must not hold the controller queue open.
    const retire = () => { void loading.then(module => module.cancel()).catch(() => {}); };
    const module = await withinDeadline(loading, deadlineAt, "TeXyoN initialization", retire, token.abort.signal);
    checkpoint();
    const inputs = texyonHelperInputs(tree);
    const stem = tree.main.replace(/\.[^.\/]+$/, "");
    const supplied = path => Object.hasOwn(tree.texts || {}, path) || Object.hasOwn(tree.assets || {}, path);
    const authored = ["bbl", "ind"].filter(ext => supplied(`${stem}.${ext}`));
    const needed = [inputs.bibliography && "bbl", inputs.index && "ind"].filter(ext => ext && !authored.includes(ext));
    let helper = null;
    let compileTree = tree;
    if (needed.length) {
      const key = JSON.stringify([currentProject, tree.main, needed, authored]);
      let cached = texyonHelpers.get(key);
      if (!texyonPreview || cached?.identity !== inputs.identity) {
        let generated = {};
        helper = await runCompileSteps({ tree, jobGeneration: generation, token, startedAt, rec,
          engineOverride: "xelatex", freshGenerated: true, onOutputs: outputs => { generated = outputs; } });
        checkpoint();
        if (!helper.ok) return { ...helper, pdf: null, synctex: null };
        const texts = {};
        for (const ext of ["bbl", "ind"]) {
          if (authored.includes(ext)) continue;
          const name = `${stem.split("/").pop()}.${ext}`;
          const bytes = generated[name] ?? generated[`${stem}.${ext}`];
          if (bytes != null) texts[`${stem}.${ext}`] = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
        }
        cached = { identity: inputs.identity, texts, provenance: helper.provenance };
        texyonHelpers.set(key, cached);
      }
      compileTree = { ...tree, texts: { ...tree.texts, ...cached.texts } };
      helper ||= { provenance: cached.provenance };
    }
    statusStore.set({ phase: "compiling", message: m.latex_compiling(), backend: "browser", engine: "texyon", release: null, progress: null });
    const result = await withinDeadline(module.compile(compileTree, { project: currentProject, texyonPreview, timeoutMs: Math.min(stepMs, remaining(deadlineAt)) }),
      deadlineAt, "TeXyoN compilation", retire, token.abort.signal);
    checkpoint();
    step.end(result?.ok ? "done" : "failed", { log: result?.log || "" });
    const answer = {
      ...result,
      attempts: result?.attempts || [],
      seconds: result?.seconds ?? (nowImpl() - startedAt) / 1000,
      job: result?.job || { id: `${currentProject}:${generation}`, project: currentProject, generation },
      provenance: result?.provenance || { backend: "browser", engine: "texyon", release: null, tools: {} },
      diagnostics: result?.diagnostics || [],
      ...(helper ? { provenance: { ...result?.provenance, backend: "browser", engine: "texyon", bibliography: helper.provenance?.bibliography, tools: helper.provenance?.tools || {} } } : {}),
      failure: result?.failure || null,
    };
    return answer;
  } catch (error) {
    checkpoint();
    const timedOut = error?.name === "WorkerTimeout";
    step.end(timedOut ? "timeout" : "failed");
    return buildResult({ job: { id: `${currentProject}:${generation}`, project: currentProject, generation }, attempts: [], startedAt, ok: false, failure: { kind: timedOut ? "timeout" : "engine", message: String(error?.message || error), stage: "browser" }, provenance: { backend: "browser", engine: "texyon", release: null, tools: {} } });
  }
}

async function runCompileSteps({ tree, jobGeneration: generationAtStart, token, startedAt, rec, engineOverride = undefined, onOutputs = undefined, freshGenerated = false }) {
  const deadlineAt = startedAt + deadlineMs;
  const checkpoint = () => {
    if (token.cancelled) throw supersededError();
  };

  const engine = engineOverride || resolveEngine(tree, currentSettings);
  const timedOutBeforeJob = (releaseId) => buildResult({
    job: {
      id: `${currentProject}:${generationAtStart}`,
      project: currentProject,
      generation: generationAtStart,
      // No snapshot digest is available when its own deadline expired.
      snapshot: "",
      inputs: "",
      main: tree?.main ?? "",
      engine,
      release: releaseId,
    },
    attempts: [],
    startedAt,
    ok: false,
    failure: { kind: "timeout", message: m.latex_compile_timeout(), stage: "browser" },
    provenance: baseProvenance(engine, releaseId === "unknown" ? null : releaseId),
  });

  let releaseEntry;
  // Reading the release index and staging the job come before the engine
  // itself, and they are part of starting it as far as anyone watching can
  // tell. A compile that reuses a loaded engine passes through quickly.
  if (!release) statusStore.set({ phase: "loading", message: m.latex_loading_compiler(), backend: "browser", engine, progress: null });
  try {
    const loadingRelease = loadRelease();
    const pendingRelease = releasePromise;
    releaseEntry = await withinDeadline(loadingRelease, deadlineAt, "LaTeX release load", () => {
      // A timed-out fetch/body read must not pin later queued jobs to the
      // same unresolved cache promise. The old request may finish harmlessly.
      if (!release && releasePromise === pendingRelease) releasePromise = null;
    }, token.abort.signal);
  } catch (error) {
    checkpoint();
    const releaseId = releaseEntry?.id || "unknown";
    if (error?.name === "WorkerTimeout" || nowImpl() >= deadlineAt) return timedOutBeforeJob(releaseId);
    let job;
    try {
      ({ job } = await makeJobWithinDeadline({ tree, generation: generationAtStart, engine, release: releaseId, deadlineAt, signal: token.abort.signal }));
      checkpoint();
    } catch (identityError) {
      checkpoint();
      if (identityError?.name === "WorkerTimeout" || nowImpl() >= deadlineAt) return timedOutBeforeJob(releaseId);
      throw identityError;
    }
    return buildResult({
      job,
      attempts: [],
      startedAt,
      ok: false,
      failure: { kind: "resources", message: String(error?.message || error), stage: "browser" },
      provenance: baseProvenance(engine, releaseEntry?.id || null),
    });
  }
  checkpoint();

  const releaseId = releaseEntry.id;
  const luatexAvailable = Boolean(releaseEntry.engines?.luatex);
  let inputs;
  let job;
  try {
    ({ inputs, job } = await makeJobWithinDeadline({ tree, generation: generationAtStart, engine, release: releaseId, deadlineAt, signal: token.abort.signal }));
    checkpoint();
  } catch (error) {
    checkpoint();
    if (error?.name === "WorkerTimeout" || nowImpl() >= deadlineAt) return timedOutBeforeJob(releaseId);
    throw error;
  }

  const attempts = [];
  // Older releases ship no LuaTeX. LuaLaTeX reaches here when the setting or
  // a `% !TEX program` directive asked for it, or when detection chose it for
  // a document that needs it; either way say the release lacks it rather
  // than failing in the engine.
  if (engine === "lualatex" && !luatexAvailable) {
    return buildResult({
      job, attempts, startedAt, ok: false,
      failure: {
        kind: "unsupported",
        message: m.latex_lualatex_unavailable(),
        stage: "browser",
      },
      provenance: baseProvenance(engine, releaseId),
    });
  }
  statusStore.set({ phase: "loading", message: m.latex_loading_compiler(), backend: "browser", release: releaseId, engine, progress: null });

  let target;
  const warmWorker = Boolean(worker) && configuredRelease === releaseEntry.id && !hasOrphans();
  const engineStep = warmWorker ? null : rec.begin({ kind: "engine", label: m.latex_step_engine(), detail: ENGINE_NAMES[engine] || engine });
  try {
    target = await ensureWorker(releaseEntry, deadlineAt, token);
    engineStep?.end("done");
  } catch (error) {
    checkpoint();
    return handleBrowserFailure({
      luatexAvailable,
      job,
      tree,
      engine,
      releaseId,
      attempts,
      startedAt,
      signal: token.abort.signal,
      kind: error?.name === "WorkerTimeout" ? "timeout" : classifyWorkerError(error, "init"),
      message: String(error?.message || error),
    });
  }
  checkpoint();

  statusStore.set({ phase: "compiling", message: m.latex_compiling(), backend: "browser", release: releaseId, engine });

  const generated = !freshGenerated && lastStaged && lastStaged.project === currentProject && lastStaged.main === tree.main ? lastStaged.generated : {};
  const stageStep = rec.begin({ kind: "stage", label: m.latex_step_stage() });
  try {
    await deadlineCall(target, "stage", { engine, tree, generated }, deadlineAt, token);
    stageStep.end("done");
    rec.endDownload();
  } catch (error) {
    checkpoint();
    return handleBrowserFailure({
      luatexAvailable,
      job,
      tree,
      engine,
      releaseId,
      attempts,
      startedAt,
      signal: token.abort.signal,
      kind: error?.name === "WorkerTimeout" ? "timeout" : classifyWorkerError(error, "resources"),
      message: String(error?.message || error),
    });
  }
  checkpoint();

  const stem = stemOf(tree.main);
  /** @type {Record<string, string|Uint8Array>} */
  let outputs = {};
  let finalLog = "";
  let lastPdf = null;
  let lastSynctex = null;
  let bibliographyProvenance = null;
  let bibliographyTools = {};
  let passes = 0;
  // Startup and per-pass timings from every `tex` reply of this job.
  const startupTimings = {};
  const passTimings = [];
  const collectTimings = (reported) => {
    if (!reported) return;
    Object.assign(startupTimings, reported.startup);
    passTimings.push(...(reported.passes || []));
  };
  const collected = () => (passTimings.length || Object.keys(startupTimings).length ? { startup: startupTimings, passes: passTimings } : null);
  const partial = () => {
    rec.sweep("timeout", m.latex_step_reason_stale_pdf());
    return partialAfterTimeout({
      job, attempts, startedAt, pdf: lastPdf, synctex: lastSynctex, log: finalLog, tree, engine, releaseId,
      bibliographyProvenance, bibliographyTools, timings: collected(),
    });
  };
  let passStep = null;
  for (;;) {
    checkpoint();
    if (nowImpl() > deadlineAt) {
      attempts.push({ stage: "browser", backend: "browser", ok: false, log: finalLog, reason: "timeout" });
      if (lastPdf) return partial();
      return handleBrowserFailure({
        luatexAvailable,
        timings: collected(),
        job,
        tree,
        engine,
        releaseId,
        attempts,
        startedAt,
        signal: token.abort.signal,
        kind: "timeout",
        message: m.latex_compile_timeout(),
      });
    }
    passes += 1;

    const beforeGenerated = pickGenerated(outputs);
    let reply;
    passStep = rec.begin({ kind: "pass", label: m.latex_step_pass({ count: passes }), detail: ENGINE_NAMES[engine] || engine });
    try {
      reply = await deadlineCall(target, "tex", { engine, main: tree.main }, deadlineAt, token);
      rec.endDownload();
    } catch (error) {
      checkpoint();
      const timedOut = error?.name === "WorkerTimeout";
      attempts.push({ stage: "browser", backend: "browser", ok: false, log: finalLog, reason: timedOut ? "timeout" : "tex" });
      if (timedOut && lastPdf) return partial();
      return handleBrowserFailure({
        luatexAvailable,
        timings: collected(),
        job,
        tree,
        engine,
        releaseId,
        attempts,
        startedAt,
        signal: token.abort.signal,
        kind: timedOut ? "timeout" : classifyWorkerError(error, "tex"),
        message: String(error?.message || error),
      });
    }
    checkpoint();

    collectTimings(reply.timings);
    outputs = { ...outputs, ...normalizeOutputs(reply.outputs) };
    finalLog = reply.log || "";
    lastPdf = toBytes(reply.pdf);
    lastSynctex = toBytes(reply.synctex);
    passStep.replied = true;
    passStep.log = finalLog;
    passStep.logName = `${stem}.log`;

    if (!(reply.status === 0 || reply.status === 1) || !lastPdf) {
      passStep.end("failed", { log: finalLog, logName: `${stem}.log` });
      attempts.push({ stage: "browser", backend: "browser", ok: false, log: finalLog, reason: "tex" });
      const missingMessage = mirrorAbsentMessage(reply.mirrorAbsent, reply.mirrorSuggestions);
      checkpoint();
      return handleBrowserFailure({
        luatexAvailable,
        timings: collected(),
        job,
        tree,
        engine,
        releaseId,
        attempts,
        startedAt,
        signal: token.abort.signal,
        kind: "tex",
        message: missingMessage || m.latex_compile_failed(),
      });
    }

    const inspected = bibliography.inspect({ stem, outputs, log: finalLog, tree });

    let indexChanged = false;
    if (inspected.makeindex) {
      const indexStep = rec.begin({ kind: "index", label: m.latex_step_index(), detail: "makeindex" });
      try {
        const idx = await deadlineCall(target, "makeindex", { stem }, deadlineAt, token);
        checkpoint();
        const ind = toBytes(idx.ind);
        if (!(idx.status === 0 || idx.status === 1) || !ind) {
          indexStep.end("failed", { log: idx.ilg || "", logName: `${stem}.ilg` });
          throw new Error(idx.ilg || "MakeIndex did not produce an index.");
        }
        indexStep.end("done", { log: idx.ilg || "", logName: `${stem}.ilg` });
        const previous = toBytes(outputs[`${stem}.ind`]);
        indexChanged = !previous || previous.length !== ind.length || previous.some((byte, i) => byte !== ind[i]);
        outputs[`${stem}.ind`] = ind;
        await deadlineCall(target, "write", { path: `${stem}.ind`, bytes: ind.buffer || ind }, deadlineAt, token);
        checkpoint();
      } catch (error) {
        checkpoint();
        indexStep.end(error?.name === "WorkerTimeout" ? "timeout" : "failed");
        if (error?.name === "WorkerTimeout") {
          attempts.push({ stage: "makeindex", backend: "browser", ok: false, log: String(error.message), reason: "timeout" });
          if (lastPdf) return partial();
          return handleBrowserFailure({ job, tree, engine, releaseId, luatexAvailable, attempts, startedAt, signal: token.abort.signal, kind: "timeout", message: String(error.message), timings: collected() });
        }
        attempts.push({ stage: "makeindex", backend: "browser", ok: false, log: String(error?.message || error), reason: "index" });
        // TeX has already produced a usable PDF. Keep it visible and retain
        // the failed helper attempt as diagnostic provenance; a broken index
        // must not replace the whole document with a failure page.
      }
    }

    // A .bib edit need not make TeX request Biber: compare the actual inputs
    // on the first pass even when an earlier BBL is already staged.
    const useBiber = inspected.biber || (releaseEntry.engines?.biber && inspected.bcf && passes === 1);
    let bibliographyChanged = false;
    if (useBiber || inspected.bibtex || inspected.bibtex8) {
      const kind = useBiber ? "biber" : inspected.bibtex8 ? "bibtex8" : "bibtex";
      const controlBytes = useBiber ? inspected.bcf : outputs[`${stem}.aux`];
      const files = {};
      for (const path of [...inspected.bibFiles, ...inspected.styleFiles, ...inspected.configFiles]) {
        const bytes = fileBytes(tree, path);
        if (bytes) files[path] = bytes;
      }
      let identity;
      try {
        if (!remaining(deadlineAt)) throw timeoutError("bibliography identity");
        identity = await withinDeadline(
          (bibliographyIdentityOverride || bibliography.identity)({ kind, controlBytes, files, engine, release: releaseId, tool: kind }),
          deadlineAt,
          "bibliography identity",
          undefined,
          token.abort.signal,
        );
        checkpoint();
      } catch (error) {
        checkpoint();
        if (error?.name === "WorkerTimeout" || nowImpl() >= deadlineAt) {
          attempts.push({ stage: "browser-bibliography", backend: "browser", ok: false, log: String(error?.message || error), reason: "timeout" });
          if (lastPdf) return partial();
          return buildResult({
            timings: collected(),
            job, attempts, startedAt, ok: false, log: finalLog,
            failure: { kind: "timeout", message: m.latex_compile_timeout(), stage: "browser-bibliography" },
            provenance: baseProvenance(engine, releaseId),
          });
        }
        throw error;
      }

      let bibResult = bibCache.get(identity) || null;
      if (bibResult) {
        bibliographyProvenance = kind === "biber" ? "browser-biber" : "bibtex";
        if (bibResult.tool?.version) bibliographyTools = { ...bibliographyTools, biber: bibResult.tool.version };
      } else if (useBiber) {
        const request = { job, stem, main: tree.main, bcf: controlBytes, files, identity };
        statusStore.set({ phase: "browser-biber", message: m.latex_updating_bibliography(), backend: "browser" });
        const biberStep = rec.begin({ kind: "bibliography", label: m.latex_step_biber(), detail: "biber" });
        const biberAbort = new AbortController();
        const relayAbort = () => biberAbort.abort();
        token.abort.signal.addEventListener("abort", relayAbort, { once: true });
        let biberTimedOut = false;
        try {
          bibResult = await withinDeadline((async () => {
            const backend = biberOverride !== undefined ? biberOverride : (biberModule ||= await import("./latex/biber.js"));
            if (token.cancelled || biberAbort.signal.aborted) throw supersededError();
            return backend.runBiber(request, {
              base: absoluteBase(), release: releaseEntry, signal: biberAbort.signal,
              // The Biber promise can keep running after this job times out.
              // Its late progress must not overwrite the status of a queued
              // compile that has since become current.
              onProgress: progress => {
                if (!token.cancelled && !biberAbort.signal.aborted) statusStore.set({ progress });
              },
            });
          })(), deadlineAt, "browser Biber", () => { biberTimedOut = true; biberAbort.abort(); }, token.abort.signal);
          checkpoint();
        } catch (error) {
          checkpoint();
          if (token.cancelled || error?.name === "Superseded") throw supersededError();
          if (biberTimedOut || error?.name === "WorkerTimeout" || nowImpl() >= deadlineAt) {
            attempts.push({ stage: "browser-biber", backend: "browser", ok: false, log: String(error?.message || error), reason: "timeout" });
            biberStep.end("timeout");
            if (lastPdf) return partial();
            return buildResult({ job, attempts, startedAt, ok: false, log: finalLog, failure: { kind: "timeout", message: m.latex_compile_timeout(), stage: "browser-biber" }, provenance: baseProvenance(engine, releaseId), timings: collected() });
          }
          if (token.cancelled || error?.name === "AbortError") throw supersededError();
          bibResult = { ok: false, error: String(error?.message || error), blg: String(error), tool: { backend: "browser" } };
          biberStep.end("failed", { log: bibResult.blg, logName: `${stem}.blg` });
        } finally {
          token.abort.signal.removeEventListener("abort", relayAbort);
          if (!bibResult && !token.cancelled) biberAbort.abort();
        }
        biberStep.end(bibResult.ok ? "done" : "failed", { log: bibResult.blg || "", logName: `${stem}.blg` });
        attempts.push({ stage: "browser-biber", backend: "browser", ok: bibResult.ok, log: bibResult.blg || "", tool: bibResult.tool?.version });
        if (!bibResult.ok) return buildResult({ job, attempts, startedAt, ok: false, log: finalLog, failure: { kind: "bibliography", message: bibResult.error || bibResult.blg || m.latex_biber_failed(), stage: "browser-biber" }, provenance: baseProvenance(engine, releaseId), timings: collected() });
        bibCache.set(identity, bibResult);
        bibliographyProvenance = "browser-biber";
        if (bibResult.tool?.version) bibliographyTools = { ...bibliographyTools, biber: bibResult.tool.version };
      } else {
        let reply2;
        const bibtexStep = rec.begin({ kind: "bibliography", label: m.latex_step_bibtex(), detail: inspected.bibtex8 ? "bibtex8" : "bibtex" });
        try {
          reply2 = await deadlineCall(target, "bibtex", { stem, eight: inspected.bibtex8 }, deadlineAt, token);
        } catch (error) {
          checkpoint();
          bibtexStep.end(error?.name === "WorkerTimeout" ? "timeout" : "failed");
          attempts.push({ stage: "browser", backend: "browser", ok: false, log: String(error?.message || error), reason: "bibliography" });
          if (error?.name === "WorkerTimeout" && lastPdf) return partial();
          return buildResult({
            timings: collected(),
            job,
            attempts,
            startedAt,
            ok: false,
            log: finalLog,
            failure: { kind: error?.name === "WorkerTimeout" ? "timeout" : classifyWorkerError(error, "bibliography"), message: String(error?.message || error), stage: "bibtex" },
            provenance: baseProvenance(engine, releaseId),
          });
        }
        checkpoint();
        bibtexStep.end(reply2.status === 0 || reply2.status === 1 ? "done" : "failed", { log: reply2.blg || "", logName: `${stem}.blg` });
        bibResult = {
          ok: reply2.status === 0 || reply2.status === 1,
          bbl: toBytes(reply2.bbl),
          blg: reply2.blg || "",
          exit: reply2.status,
          tool: { name: inspected.bibtex8 ? "bibtex8" : "bibtex", version: "browser", backend: "browser" },
        };
        bibCache.set(identity, bibResult);
        bibliographyProvenance = "bibtex";
        attempts.push({ stage: "browser", backend: "browser", ok: bibResult.ok, log: bibResult.blg, tool: bibResult.tool.name });
      }

      if (bibResult?.bbl) {
        const previous = toBytes(outputs[`${stem}.bbl`]);
        bibliographyChanged = !previous || previous.length !== bibResult.bbl.length || previous.some((byte, i) => byte !== bibResult.bbl[i]);
        outputs[`${stem}.bbl`] = bibResult.bbl;
        try {
          await deadlineCall(target, "write", { path: `${stem}.bbl`, bytes: bibResult.bbl.buffer || bibResult.bbl }, deadlineAt, token);
        } catch (error) {
          checkpoint();
          if (error?.name === "WorkerTimeout" && lastPdf) {
            attempts.push({ stage: "write-bibliography", backend: "browser", ok: false, log: String(error.message), reason: "timeout" });
            return partial();
          }
          if (error?.name === "WorkerTimeout") return buildResult({ job, attempts, startedAt, ok: false, log: finalLog, failure: { kind: "timeout", message: error.message, stage: "write-bibliography" }, provenance: baseProvenance(engine, releaseId), timings: collected() });
          /* the next tex pass will simply see the same undefined citations */
        }
        checkpoint();
      }
    }

    lastStaged = { project: currentProject, main: tree.main, inputs, bibIdentity: bibliographyProvenance ? job.snapshot : lastStaged?.bibIdentity, generated: pickGenerated(outputs) };

    const afterGenerated = pickGenerated(outputs);
    const generatedChanged = Object.keys({ ...beforeGenerated, ...afterGenerated }).some((path) => {
      const before = toBytes(beforeGenerated[path]);
      const after = toBytes(afterGenerated[path]);
      return !before || !after || before.length !== after.length || before.some((byte, index) => byte !== after[index]);
    });
    // Undefined-reference warnings alone are not progress. A typo should
    // retain its diagnostic without spending every pass budget forever.
    const explicitlyRequestsRerun = /Label\(s\) may have changed|Rerun to get cross-references right/i.test(finalLog);
    const labelsChanged = logMod.rerun(finalLog) && generatedChanged;
    const needsRerun = (indexChanged || bibliographyChanged || explicitlyRequestsRerun
      || labelsChanged) && passes < MAX_PASSES;
    const again = needsRerun
      ? (bibliographyChanged ? m.latex_step_reason_bibliography()
        : indexChanged ? m.latex_step_reason_index()
        : explicitlyRequestsRerun ? m.latex_step_reason_rerun()
        : m.latex_step_reason_labels())
      : "";
    passStep.end("done", {
      log: finalLog,
      logName: needsRerun ? `${stem}-pass-${passes}.log` : `${stem}.log`,
      ...(again ? { reason: again } : {}),
    });
    if (!needsRerun) break;
  }

  onOutputs?.(outputs);
  attempts.push({ stage: "browser", backend: "browser", ok: true, log: finalLog });
  const diagnostics = logMod.parse(finalLog, { main: tree.main, paths: treePaths(tree) });
  return buildResult({
    timings: collected(),
    job,
    attempts,
    startedAt,
    ok: true,
    pdf: lastPdf,
    synctex: lastSynctex,
    log: finalLog,
    diagnostics,
    failure: null,
    provenance: { backend: "browser", bibliography: bibliographyProvenance, engine, release: releaseId, tools: bibliographyTools },
  });
}

/// What the status says once nothing is running: the last compile's verdict,
/// or an idle store when no compile has finished in this session.
function settled(result) {
  if (!result) return { phase: "idle", message: "" };
  return {
    phase: result.ok ? "ready" : "failed",
    message: result.ok ? m.latex_preview_ready() : m.latex_failed_keeps_previous(),
  };
}

/** Update a completed viewport job when its background pages finish.
 * @param {number | undefined} generation
 * @param {{ok: boolean, diagnostics: any[], log: string}} result
 */
export function acceptTexyonTail(generation, result) {
  const last = statusStore.get().lastResult;
  if (running || queued.length || currentSettings.engine !== "texyon" ||
      generation == null || generation !== jobGeneration ||
      last?.job?.generation !== generation) return;
  const updated = { ...last, ...result };
  statusStore.set({ lastResult: updated, ...settled(updated), progress: null });
}

// --- The queue ---------------------------------------------------------------

function pump() {
  if (running || !queued.length) return;
  const { tree, waiting, failing, steps, texyonPreview, protected: jobProtected } = queued.shift();
  running = true;
  jobGeneration += 1;
  const mine = jobGeneration;
  const token = { cancelled: false, abort: new AbortController() };
  activeToken = token;
  activeCallbacks = { waiting, failing, protected: jobProtected };
  const startedAt = nowImpl();

  runCompile({ tree, jobGeneration: mine, token, startedAt, steps, texyonPreview })
    .then((result) => {
      if (token.cancelled) return;
      lastPassMs = Math.max(0, nowImpl() - startedAt);
      if (result.job.generation >= newestResolvedGeneration) {
        newestResolvedGeneration = result.job.generation;
        statusStore.set({
          lastResult: result,
          ...settled(result),
          backend: result.provenance?.backend || null,
          progress: null,
        });
      }
      const answer = { ...result, compiledTree: tree };
      for (const resolve of waiting) resolve(answer);
    })
    .catch((error) => {
      if (token.cancelled) return;
      for (const reject of failing) reject(error);
    })
    .finally(() => {
      if (activeToken === token) {
        running = false;
        activeToken = null;
        activeCallbacks = null;
      }
      pump();
    });
}

/// How long the preview should wait for the source to be quiet before it
/// compiles, in milliseconds.
/** @param {number} [passMs] Supply the HTML timing, or default to the last PDF pass. */
export function debounce(passMs = lastPassMs ?? DEBOUNCE_MAX) {
  return Math.min(DEBOUNCE_MAX, Math.max(DEBOUNCE_MIN, passMs));
}

/// Compiles a tree. `manual` marks a request the reader is starting
/// immediately rather than after its debounce; the queue behaves the same
/// either way; the reader is the one that decides when to call this.
/// `exact` keeps a caller's snapshot as its own queue entry instead of
/// coalescing it with preview requests. `steps` is an optional build-steps
/// recorder. When a newer preview replaces a queued one, the job runs once
/// and records into the newest call's recorder.
/// TeXyoN full builds keep their captured trees across later requests.
/** @param {any} tree @param {{ manual?: boolean, exact?: boolean, steps?: any, signal?: AbortSignal | null, texyonPreview?: import("./latex/texyon.js").TexyonPreview }} [options] */
export function compile(tree, { manual = false, exact = false, steps = null, texyonPreview = undefined, signal = null } = {}) {
  if (!currentProject) return Promise.reject(new Error("no LaTeX project configured"));
  if (signal?.aborted) return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      fn(value);
    };
    const onResolve = (value) => finish(resolve, value);
    const onReject = (error) => finish(reject, error);
    const abort = () => {
      const error = new DOMException("The operation was aborted", "AbortError");
      for (const entry of queued) {
        const index = entry.waiting.indexOf(onResolve);
        if (index >= 0) { entry.waiting.splice(index, 1); entry.failing.splice(index, 1); }
      }
      const retained = queued.filter((entry) => entry.waiting.length > 0);
      queued.splice(0, queued.length, ...retained);
      if (activeCallbacks) {
        const index = activeCallbacks.waiting.indexOf(onResolve);
        if (index >= 0) { activeCallbacks.waiting.splice(index, 1); activeCallbacks.failing.splice(index, 1); }
      }
      onReject(error);
    };
    signal?.addEventListener("abort", abort, { once: true });
    const protectedRequest = manual || exact;
    if (queued.length) {
      const stale = queued.at(-1);
      // Exports must keep the exact snapshot they requested. Preview renders
      // still coalesce with one another, but may not replace an export (or be
      // absorbed into one) while it waits behind the active compile.
      const full = manual || !texyonPreview;
      const staleFull = stale.manual || !stale.texyonPreview;
      if (protectedRequest || stale.protected || (currentSettings.engine === "texyon" && stale.tree !== tree && (full || staleFull))) {
        queued.push({ tree, manual, exact, protected: protectedRequest, steps, texyonPreview: manual || exact ? undefined : texyonPreview, waiting: [onResolve], failing: [onReject] });
      } else {
        queued[queued.length - 1] = { tree, manual: manual || stale.manual, protected: false, steps: steps || stale.steps, texyonPreview: manual || stale.manual || !stale.texyonPreview ? undefined : texyonPreview, waiting: [...stale.waiting, onResolve], failing: [...stale.failing, onReject] };
      }
    } else {
      queued.push({ tree, manual, exact, protected: protectedRequest, steps, texyonPreview: manual || exact ? undefined : texyonPreview, waiting: [onResolve], failing: [onReject] });
    }
    pump();
  });
}

/// Discards the running and queued jobs. Both reject with
/// `error.name === "Superseded"`; the run already in flight keeps executing
/// in the background (a worker command cannot be un-awaited) but its result
/// is discarded by the same token every checkpoint above already checks.
/// The worker is kept: each call still pending on it becomes an orphan. Its
/// caller is rejected now, its entry and deadline timer stay until the worker
/// answers, and the next job waits for the orphans before it reuses the worker
/// (see `ensureWorker`). An orphan whose timer fires retires the worker.
export function cancel({ previewOnly = false } = {}) {
  // A completed viewport compile can still have a tail running.
  if (currentSettings.engine === "texyon" && (!previewOnly || (activeCallbacks && !activeCallbacks.protected))) texyonModulePromise?.then(module => module.cancel()).catch(() => {});
  const error = supersededError();
  const discarded = previewOnly ? queued.some(job => !job.protected) || Boolean(activeCallbacks && !activeCallbacks.protected) : queued.length > 0 || Boolean(activeToken && !activeToken.cancelled);
  const remaining = [];
  for (const job of queued) {
    if (previewOnly && job.protected) remaining.push(job);
    else for (const reject of job.failing) reject(error);
  }
  queued.splice(0, queued.length, ...remaining);
  if (activeToken && !activeToken.cancelled && (!previewOnly || (activeCallbacks && !activeCallbacks.protected))) {
    activeToken.cancelled = true;
    activeToken.abort.abort();
    if (activeCallbacks) for (const reject of activeCallbacks.failing) reject(error);
    activeCallbacks = null;
    for (const [, pending] of pendingCalls) {
      pending.orphan = true;
      pending.reject(error);
    }
    running = false;
    activeToken = null;
  }
  // A cancelled run is the one thing that never reaches the resolution above,
  // and the phase it set on its way in -- "loading", "compiling",
  // "browser-biber" -- is what the preview pane reads as "still compiling".
  // Leaving it there is what made that indicator outlive every compile in the
  // session. The status goes back to what the last finished compile said, or
  // to idle when there has not been one.
  if (discarded && !(previewOnly && activeCallbacks?.protected)) {
    const last = statusStore.get().lastResult;
    statusStore.set({ ...settled(last), progress: null });
  }
  pump();
}

export function cancelPreview() { cancel({ previewOnly: true }); }

export function status() {
  return statusStore.get();
}

export function subscribe(listener) {
  return statusStore.subscribe(listener);
}

export const resources = {
  async size() {
    const module = await getResources();
    return module ? module.size() : 0;
  },
  async clear() {
    const module = await getResources();
    if (module) return module.clear();
  },
  async persist() {
    const module = await getResources();
    if (module) return module.persist();
  },
};

/// Test-only injection. Not part of the public contract --
/// `latex-controller.mjs` is the only caller.
export const _testing = {
  /** @param {{ worker?: any, biber?: any, bibliographyIdentity?: (input: any) => Promise<string>, snapshotDigest?: (tree: any) => Promise<string>, resources?: any, texyon?: any, fetch?: typeof fetch, now?: () => number, deadlineMs?: number, stepMs?: number }} [options] */
  inject({ worker: WorkerOverride, biber: browserBiberModule, bibliographyIdentity, snapshotDigest: snapshotDigestImpl, resources: resourcesModule, texyon: texyonOverride, fetch: fetchOverride, now, deadlineMs: deadlineOverride, stepMs: stepOverride } = {}) {
    if (texyonOverride !== undefined) texyonModulePromise = Promise.resolve(texyonOverride);
    if (WorkerOverride !== undefined) WorkerClass = WorkerOverride;
    if (browserBiberModule !== undefined) biberOverride = browserBiberModule;
    if (bibliographyIdentity !== undefined) bibliographyIdentityOverride = bibliographyIdentity;
    if (snapshotDigestImpl !== undefined) snapshotDigestOverride = snapshotDigestImpl;
    if (resourcesModule !== undefined) resourcesOverride = resourcesModule;
    if (fetchOverride !== undefined) {
      fetchImpl = fetchOverride;
      // A new fetch means a check is simulating a different deployment;
      // `release.json` is cached for the module's whole lifetime otherwise,
      // which would leak one scenario's release into the next.
      release = null;
      releasePromise = null;
    }
    if (now !== undefined) nowImpl = now;
    if (deadlineOverride !== undefined) deadlineMs = deadlineOverride;
    if (stepOverride !== undefined) stepMs = stepOverride;
  },
  /// Drops the worker, so a check that needs a fresh one can ask for it now
  /// that switching projects keeps the warm worker.
  retireWorker() {
    retireWorker();
  },
  reset() {
    retireWorker();
    WorkerClass = typeof Worker !== "undefined" ? Worker : null;
    biberOverride = undefined;
    bibliographyIdentityOverride = undefined;
    snapshotDigestOverride = undefined;
    biberModule?.cancel();
    biberModule = undefined;
    resourcesOverride = undefined;
    texyonModulePromise?.then(module => module.cancel()).catch(() => {});
    texyonModulePromise = null;
    fetchImpl = (input, init) => fetch(input, init);
    nowImpl = () => Date.now();
    deadlineMs = DEADLINE_MS;
    stepMs = STEP_MS;
    lastPassMs = null;
    release = null;
    releasePromise = null;
  },
};
