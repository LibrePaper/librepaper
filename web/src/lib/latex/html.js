import { authenticatedRelease } from "./release-auth.js";
// HTML previews have their own engine lifetime: switching the View menu must
// not change the PDF compiler's settings or bibliography state.
import { createEngine } from "./driver.js";
import { fetchVerified, warmRelease } from "./resources.js";
import { m } from "../paraglide/messages.js";
import { stageEngine } from "./staging.js";
import { visualModule } from "../visual-module.js";

const DEADLINE_MS = 240_000;

/// Wraps a build-steps recorder (or nothing) so the steps it opened can all be
/// ended at once when the job stops before they did.
function trackSteps(steps) {
  const open = new Set();
  return {
    begin(spec) {
      if (!steps) return null;
      const handle = steps.begin(spec);
      open.add(handle);
      return handle;
    },
    sweep(status) {
      for (const handle of open) handle.end(status);
      open.clear();
    },
    present: Boolean(steps),
  };
}

/** @typedef {{url: string, sha256: string, size: number}} LatexAsset */
/** A file has the app's own `url`; a `module` is looked up in the page's module map.
 * @typedef {{size: number, sha256: string, url?: string, module?: string}} OxideAsset */
/** @typedef {{root: string, worker: string, files: Record<string, OxideAsset>}} OxideAssets */
/** @typedef {{worker: string, files?: string[]}} LatexEngineSpec */
/** @typedef {{format: number, id: string, digest?: string, files: Record<string, LatexAsset>, bundles?: {index: string, sha256: string}, engines: {latexml?: LatexEngineSpec}}} LatexRelease */

function superseded() {
  return Object.assign(new Error("Preview superseded"), { name: "Superseded" });
}

function projectPath(path) {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") ||
      path.includes("\0") || path.split("/").some((part) => part === ".." || part === "." || !part)) {
    throw new Error(`Invalid project file path: ${path}`);
  }
  return path;
}

const ERROR_LINE = /^(?:! )?((?:LaTeX|Package \S+|Class \S+) Error: .*)$/;
const TEX_ERROR_LINE = /^! (.*)$/;
const CONTINUATION_LINE = /^\([^)]+\)\s*(.*)$/;
const MAX_DIAGNOSTICS = 10;
const ANSI = /\x1b\[[0-9;]*m/g;
const LATEXML_HEADER = /^(Error|Warning|Fatal):([^:\s]*):(\S*)\s*(.*)$/;
const LATEXML_AT = /^\tat (.+?); line (\d+) col (\d+)(?: - line (\d+) col (\d+))?/;

/** @param {{file?: string, line?: number, column?: number, end_line?: number, end_column?: number}} [at] */
function diagnostic(message, hints, main, severity = "error", at = {}) {
  const line = at.line ?? 0;
  const column = at.column ?? 0;
  return {
    severity, message, hints, file: at.file ?? main, line, column,
    end_line: at.end_line ?? line, end_column: at.end_column ?? column,
  };
}

/** Finds the project file a LaTeXML source name refers to, if any. */
function resolvePath(name, paths) {
  if (paths.includes(name)) return name;
  if (paths.includes(`${name}.tex`)) return `${name}.tex`;
  return paths.find((path) => path.split("/").pop().replace(/\.[^.]*$/, "") === name) ?? null;
}

function hintsFor(message) {
  if (message.includes("Cannot run piped system commands")) {
    return [m.html_hint_external_programs()];
  }
  if (message.includes("Mismatched LaTeX support files")) {
    return [m.html_hint_support_files()];
  }
  return [];
}

/**
 * Turns a LaTeX or LaTeXML log into the diagnostics worth showing: errors
 * first, then warnings, each capped. Returns [] when nothing was recognised.
 * @param {string|null|undefined} log
 * @param {{main: string, paths: string[]}} project
 */
export function logDiagnostics(log, { main, paths }) {
  const lines = String(log ?? "").split("\n").map((line) => line.replace(ANSI, ""));
  const seen = new Set();
  const errors = [];
  const warnings = [];
  const add = (severity, message, at) => {
    if (!message) return;
    const item = diagnostic(message, hintsFor(message), main, severity, at);
    const key = [item.severity, item.file, item.line, item.message].join("\0");
    if (seen.has(key)) return;
    seen.add(key);
    (severity === "warning" ? warnings : errors).push(item);
  };
  for (let i = 0; i < lines.length; i++) {
    const record = lines[i].match(LATEXML_HEADER);
    if (record) {
      const [, kind, category, object, rest] = record;
      const parts = [rest.trim() || `${category} ${object}`.trim()];
      let location = null;
      for (let j = i + 1; j < lines.length && lines[j].startsWith("\t"); j++) {
        i = j;
        const found = lines[j].match(LATEXML_AT);
        if (found) location = found;
        else if (lines[j].startsWith("\tIn /")) continue;
        else if (lines[j].trim()) parts.push(lines[j].trim());
      }
      const file = location ? resolvePath(location[1], paths) : null;
      const at = file ? {
        file,
        line: Number(location[2]),
        column: Number(location[3]),
        end_line: location[4] && Number(location[4]),
        end_column: location[5] && Number(location[5]),
      } : {};
      add(kind === "Warning" ? "warning" : "error", parts.join(" "), at);
      continue;
    }
    const match = lines[i].match(ERROR_LINE) ?? lines[i].match(TEX_ERROR_LINE);
    if (!match) continue;
    const parts = [match[1].trim()];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].match(CONTINUATION_LINE);
      if (!next) break;
      if (next[1].trim()) parts.push(next[1].trim());
      i = j;
    }
    add("error", parts.join(" "), {});
  }
  return [...errors.slice(0, MAX_DIAGNOSTICS), ...warnings.slice(0, MAX_DIAGNOSTICS)];
}

// LaTeXML ends every page with "Generated by LaTeXML" and its mascot, which is not part of the document.
export function withoutFooter(html) {
  return html.replace(/<footer class="ltx_page_footer">[\s\S]*?<\/footer>/, "");
}

/** @param {{oxide?: OxideAssets|null, makeEngine?: typeof createEngine, request?: (input: string|URL, init?: RequestInit) => Promise<Response>, verified?: typeof fetchVerified, deadline?: number}} [options] */
export function createHtmlCompiler({
  oxide = null,
  makeEngine = createEngine,
  request = (input, init) => fetch(input, init),
  verified = fetchVerified,
  deadline = DEADLINE_MS,
} = {}) {
  // Only the build can supply this inventory. The document and mirror never
  // choose the executable (the build pins its digest), and the authenticated
  // release still owns TeX Live. The page's module map is set after this
  // module loads, so a module's address is read when a compile starts.
  const localInventory = () => oxide && Object.fromEntries(Object.entries(oxide.files).map(([name, file]) => {
    const address = file.module ? visualModule(file.module) : file.url;
    if (!address) throw new Error(`Missing Visual module ${file.module}`);
    return [name, { ...file, url: new URL(address, globalThis.location.origin).href }];
  }));
  let engine = null;
  let engineKey = null;
  // Settles when this compiler first starts an engine, so Visual's drawn
  // blocks never load LaTeXML for a preview that does not use it.
  /** @type {(value?: unknown) => void} */
  let engineStarted = () => {};
  const firstEngine = new Promise((resolve) => { engineStarted = resolve; });
  /** @type {number|null} */
  let warmSeconds = null;
  let hasCompiled = false;
  let timingMain = null;
  /** @type {LatexRelease|null} */
  let pinned = null;
  let pinnedBase = null;
  /** @type {{base: string, pending: Promise<LatexRelease>}|null} */
  let pinnedRequest = null;
  let queued = [];
  let running = false;
  let activeJob = null;
  let cancelActive = null;
  let activeProtected = false;
  let epoch = 0;
  // Engines whose start-up timings an earlier result already carried.
  const reported = new WeakSet();

  function retire() {
    engine?.terminate();
    engine = null;
    engineKey = null;
    warmSeconds = null;
  }

  function cancel({ keepWarm = false, previewOnly = false } = {}) {
    const cancelsActive = !previewOnly || !activeProtected;
    if (cancelsActive) epoch++;
    // A view switch can reuse an idle runtime and its loaded TeX resources.
    // Active jobs still need termination: their worker may be mutating state.
    if (cancelsActive && (!keepWarm || running)) retire();
    if (cancelsActive) cancelActive?.(superseded());
    const retained = [];
    for (const job of queued.splice(0)) {
      if (previewOnly && job.options.protected) retained.push(job);
      else job.reject(superseded());
    }
    queued = retained;
  }

  /** @param {string} base @param {Record<string, unknown>} [settings] */
  async function configuration(base, settings = {}) {
    base = new URL(base, globalThis.location?.href || "http://localhost/").href;
    if (!base.endsWith("/")) base += "/";
    if (pinnedBase !== base || !pinned) {
      if (!pinnedRequest || pinnedRequest.base !== base) {
        const pending = (async () => {
          const response = await request(new URL("release.json", base));
          if (!response.ok) throw new Error(m.html_release_unavailable({ status: response.status }));
          const data = await authenticatedRelease(response);
          if (data.format !== 2) throw new Error("Unsupported LaTeX release format");
          return /** @type {LatexRelease} */ (data);
        })();
        pinnedRequest = { base, pending };
      }
      const captured = pinnedRequest;
      try { pinned = await captured.pending; pinnedBase = base; }
      finally { if (pinnedRequest === captured) pinnedRequest = null; }
    }
    // HTML previews always use the release the server pinned (`base` is its
    // directory). Legacy per-document release values are deliberately ignored.
    const capturedSettings = { ...settings };
    delete capturedSettings.release;
    const release = pinned;
    const releaseId = release.id;
    const spec = release?.engines?.latexml;
    if (!spec) throw new Error(m.html_renderer_missing());
    const capturedRelease = structuredClone(release);
    return {
      base, releaseId, release: capturedRelease, settings: capturedSettings,
      fallback: false,
      identity: JSON.stringify({ base, releaseId, release: capturedRelease, settings: capturedSettings, metadataVersion: 1, oxide: oxide?.root }),
    };
  }

  // The steps of the compile now running, for the engine's download reports.
  let activeSteps = null;
  let downloadStep = null;
  /** @param {{ bundle?: string, size?: number }} [report] */
  const noteDownload = ({ bundle, size } = {}) => {
    if (!activeSteps?.present || !bundle) return;
    const detail = typeof size === "number" ? `${bundle}, ${(size / 1e6).toFixed(1)} MB` : bundle;
    if (downloadStep) downloadStep.update({ detail });
    else downloadStep = activeSteps.begin({ kind: "download", label: m.latex_step_download(), detail });
  };

  async function prepare(base, settings, current, captured, steps) {
    const resolved = captured || await configuration(base, settings);
    if (current !== epoch) throw superseded();
    const localFiles = localInventory();
    const { releaseId, release } = resolved;
    base = resolved.base;
    const spec = oxide && localFiles
      ? { worker: oxide.worker, files: Object.keys(localFiles) }
      : release.engines.latexml;
    const files = localFiles ?? release.files;
    const key = resolved.identity;
    if (engine && engineKey === key) return engine;
    retire();
    const bundleFile = Object.values(release.files || {}).find((file) => file?.url === release.bundles?.index);
    if (!bundleFile || !/^[a-f0-9]{64}$/.test(bundleFile.sha256) || !Number.isInteger(bundleFile.size) || bundleFile.size < 0 ||
        bundleFile.sha256 !== release.bundles?.sha256) throw new Error("Missing verified TeX bundle index");
    const indexUrl = new URL(release.bundles.index, base);
    // The index downloads while the engine files do; both are still verified
    // against their pinned digests before use.
    const indexRequest = verified(
      { ...release, digest: releaseId }, indexUrl.href, { sha256: bundleFile.sha256, size: bundleFile.size },
    ).then(async (response) => new Uint8Array(await response.arrayBuffer()));
    indexRequest.catch(() => {});
    const engineStep = steps.begin({ kind: "engine", label: m.latex_step_engine_html(), detail: "LaTeXML" });
    const target = makeEngine({
      kind: "latexml",
      onDownload: noteDownload,
      url: localFiles?.[spec.worker]?.url ?? new URL(spec.worker, base).href,
      workingSetKey: oxide ? `latexml-${encodeURIComponent(oxide.root)}` : undefined,
      base,
      texliveUrl: new URL(".", indexUrl).href,
      release,
      assets: Object.fromEntries((() => {
        const names = [...new Set(spec.files || [spec.worker])];
        if (!names.includes(spec.worker)) throw new Error(`Incomplete latexml asset inventory: ${spec.worker}`);
        return names;
      })().map((name) => {
        const file = files?.[name];
        if (!file || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isInteger(file.size) || file.size < 0) {
          throw new Error(`Missing or invalid manifest metadata for latexml asset ${name}`);
        }
        return [name, file];
      })),
      workerName: spec.worker,
    });
    engine = target;
    engineStarted();
    const [, index] = await Promise.all([target.init(), indexRequest]);
    if (current !== epoch) throw superseded();
    const loaded = await target.loadBundleIndex(index);
    if (current !== epoch) throw superseded();
    if (loaded?.result !== "ok") throw new Error(m.html_bundle_index_failed());
    downloadStep?.end("done");
    downloadStep = null;
    engineStep?.end("done");
    engineKey = key;
    warmSeconds = null;
    hasCompiled = false;
    return target;
  }

  async function run(job, current) {
    const { tree, options } = job;
    const started = Date.now();
    // A queued historical render carries the release identity resolved by
    // the caller. Its base is authoritative; consulting the live chooser
    // here could fetch a different release than the cache key names.
    const base = new URL(options.configuration?.base || options.base, globalThis.location?.href || "http://localhost/").href;
    const steps = job.steps;
    activeSteps = steps;
    downloadStep = null;
    const target = await prepare(base.endsWith("/") ? base : `${base}/`, options.settings, current, options.configuration, steps);
    if (current !== epoch) throw superseded();
    const compileStarted = Date.now();
    projectPath(tree.main);
    if (timingMain !== tree.main) {
      timingMain = tree.main;
      warmSeconds = null;
      hasCompiled = false;
    }
    for (const path of [...Object.keys(tree.texts ?? {}), ...Object.keys(tree.assets ?? {})]) projectPath(path);
    await stageEngine(target, tree, { canRetain: target.supportsLatexmlRetain === true });
    if (current !== epoch) throw superseded();
    target.setMainFile(tree.main);
    const convertStep = steps.begin({ kind: "convert", label: m.latex_step_convert(), detail: "LaTeXML" });
    // `warm` is opt-in: the engine reuses a digested preamble only when asked.
    // Absent by default, so the request is unchanged for every other caller.
    const result = await target.run("compilelatex", options.warm === true ? { warm: true } : {});
    if (current !== epoch) throw superseded();
    // A WASM trap can leave Rust's thread-local state borrowed or incomplete.
    // Document errors are reusable; a failed runtime needs a fresh worker.
    if (result.status < 0) retire();
    const startup = {};
    if (target.timings && !reported.has(target)) {
      reported.add(target);
      startup.latexml = target.timings;
    }
    const ok = result.ok && typeof result.html === "string" && result.html.length > 0;
    const diagnostics = logDiagnostics(result.log, { main: tree.main, paths: Object.keys({ ...tree.texts, ...tree.assets }) });
    if (!ok && !diagnostics.some((item) => item.severity === "error")) {
      // A log the parser found nothing in still ends with the engine's last word.
      const tail = String(result.log ?? "").split("\n").filter((line) => line.trim()).slice(-12).join("\n");
      diagnostics.push(diagnostic(tail || m.html_conversion_failed(), [], tree.main));
    }
    const ended = Date.now();
    const seconds = (ended - started) / 1000;
    if (ok) {
      const lastSeconds = (ended - compileStarted) / 1000;
      const preambleRebuilt = /warmed preamble in /.test(String(result.log ?? ""));
      if (options.warm === true && hasCompiled && !preambleRebuilt) {
        warmSeconds = warmSeconds == null ? lastSeconds : warmSeconds * 0.7 + lastSeconds * 0.3;
      } else if (preambleRebuilt) {
        warmSeconds = null;
      }
    }
    hasCompiled = true;
    convertStep?.end(ok ? "done" : "failed", { log: String(result.log ?? ""), logName: "latexml.log" });
    return {
      // Keep DOM paths in the sidecar aligned with the serialized document.
      html: ok ? (oxide ? result.html : withoutFooter(result.html)) : null,
      ...(oxide ? { status: result.status } : {}),
      ...(oxide && ok && typeof result.provenance === "string" ? { provenance: result.provenance } : {}),
      sources: ok && Array.isArray(result.sources) ? result.sources : null,
      pdf: null,
      ok,
      seconds,
      log: result.log,
      diagnostics,
      timings: {
        startup,
        passes: [{ kind: "latexml", phaseTimings: result.phaseTimings ?? null, bundleStats: result.bundleStats ?? null }],
      },
    };
  }

  async function drain() {
    if (running) return;
    running = true;
    while (queued.length) {
      const job = queued.shift();
      activeJob = job;
      activeProtected = Boolean(job.options.protected);
      const current = epoch;
      let timer;
      let timedOut = false;
      try {
        const result = await Promise.race([
          run(job, current),
          new Promise((_, reject) => {
            cancelActive = reject;
            timer = setTimeout(() => {
              epoch++;
              retire();
              timedOut = true;
              reject(new Error(m.html_timeout()));
            }, deadline);
          }),
        ]);
        job.resolve(result);
      } catch (error) {
        retire();
        job.steps.sweep(timedOut ? "timeout" : error?.name === "Superseded" ? "skipped" : "failed");
        job.reject(error);
      } finally {
        clearTimeout(timer);
        cancelActive = null;
        activeProtected = false;
        activeJob = null;
      }
    }
    running = false;
  }

  function compile(tree, options = {}) {
    if (options.signal?.aborted) return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
    const protectedRequest = Boolean(options.exact || options.protected);
    const coalesces = !options.manual && !protectedRequest;
    // Snapshot before waiting: a later edit must never mutate a queued job.
    const capturedConfiguration = options.configuration == null
      ? null : structuredClone(options.configuration);
    const snapshot = {
      main: tree.main,
      texts: { ...tree.texts },
      assets: Object.fromEntries(Object.entries(tree.assets || {}).map(([path, bytes]) => [path, bytes.slice()])),
    };
    return new Promise((resolve, reject) => {
      const job = {
        tree: snapshot,
        steps: trackSteps(options.steps),
        coalesces,
        options: {
          ...options,
          protected: protectedRequest,
          settings: { ...options.settings },
          configuration: capturedConfiguration,
        },
        resolve: (value) => { options.signal?.removeEventListener("abort", abort); resolve(value); },
        reject: (error) => { options.signal?.removeEventListener("abort", abort); reject(error); },
      };
      const abort = () => {
        const index = queued.indexOf(job);
        if (index >= 0) queued.splice(index, 1);
        else if (activeJob === job) {
          // Aborting the caller must stop an active LaTeXML/Oxide compile too;
          // otherwise its worker remains occupied until the long deadline.
          epoch++;
          retire();
          cancelActive?.(new DOMException("The operation was aborted", "AbortError"));
        }
        job.reject(new DOMException("The operation was aborted", "AbortError"));
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      if (!coalesces) queued.push(job);
      else {
        const replaceable = queued.findLastIndex((candidate) => candidate.coalesces);
        if (replaceable >= 0) {
          queued[replaceable].reject(superseded());
          queued[replaceable] = job;
        } else queued.push(job);
      }
      void drain();
    });
  }

  /// Fetches the release, engine files, bundle index and core bundle ahead of
  /// the first compile, all but the release at once. Never rejects.
  /** @param {string} base @param {Record<string, unknown>} [settings] */
  async function warm(base, settings = {}) {
    try {
      const resolved = await configuration(base, settings);
      const { release } = resolved;
      const localFiles = localInventory();
      const inventory = oxide && localFiles ? {
        ...release,
        files: { ...release.files, ...localFiles },
        engines: { latexml: { worker: oxide.worker, files: Object.keys(localFiles) } },
      } : release;
      await warmRelease(inventory, resolved.base, ["latexml"], { verified });
    } catch { /* best effort: a compile fetches what it needs */ }
  }

  /** Smoothed seconds for successful warm compiles, or null before one has. */
  const lastCompileSeconds = () => warmSeconds;

  const engineReady = () => firstEngine;

  return { compile, cancel, configuration, warm, lastCompileSeconds, engineReady };
}

// Production has one LaTeXML HTML compiler for both Preview and Visual. The
// oxide inventory is injected by the build; createHtmlCompiler remains
// available above for standalone harnesses and tests that provide their own
// engine.
const compiler = createHtmlCompiler({ oxide: import.meta.env?.LP_OXIDE ?? null });
export const compile = compiler.compile;
export const cancel = compiler.cancel;
export const configuration = compiler.configuration;
export const warm = compiler.warm;
export const lastCompileSeconds = compiler.lastCompileSeconds;
export const engineReady = compiler.engineReady;
