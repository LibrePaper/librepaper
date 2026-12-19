// The LibrePaper desktop app, as a browser client.
//
// The desktop app loads this page in its own window and answers requests at a
// base URL it publishes as `window.__LIBREPAPER_DESKTOP__`. It adds the local
// credential and the page's origin itself, so this file holds no address, no
// token and no pairing. Outside the desktop app there is nothing to call and
// every feature call throws `DesktopOnly`. This module answers "run this job
// on the desktop app", nothing about routing or fallback order.
//
// Every dependency this file needs from the ambient browser -- fetch,
// wall clock, the wait between polls -- is reached through `deps`
// rather than the global directly, so `web/tests/integration/build-local.mjs` can run
// this exact code under Node with no browser at all. `_testing.inject`
// overrides them; `_testing.reset` restores the defaults and clears every
// module-level variable so checks do not leak into each other.

import { bytesOf, toArrayBuffer } from "../bytes.js";
import { named } from "../latex/errors.js";
import { m } from "../paraglide/messages.js";
import { cellProgress } from "./cell-progress.js";
import { isLegacy, outcome, rangeOf, sinceMet } from "./negotiate.js";

/** @typedef {{ fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, now: () => number, wait: (ms: number, signal?: AbortSignal) => Promise<void>, location: () => Location | null, replaceHash: (hash: string) => void }} DesktopDeps */
/** @typedef {{ generation?: number, deadlineSeconds?: number, snapshot?: string, wanted?: string[], refreshCache?: boolean }} DesktopJob */
/** @typedef {{ main: string, texts?: Record<string, string>, assets?: Record<string, Uint8Array | ArrayBuffer | string>, digests?: Record<string, string>, files?: Record<string, unknown> }} DesktopTree */
/** @typedef {{ path: string, sha256: string, size: number }} ManifestFile */
/** @typedef {{ update: (change: { detail?: string }) => void, end: (status?: string, options?: { log?: string | null, logName?: string | null, reason?: string }) => void }} StepHandle */
/** @typedef {{ begin: (step: { kind: string, label: string, detail?: string, reason?: string }) => StepHandle }} StepRecorder */
/** @typedef {{ signal?: AbortSignal, onProgress?: (progress: { done: number, total: number, scope?: string }) => void, steps?: StepRecorder | null, canExecute?: () => boolean }} BuildCallbacks */
/** @typedef {{ status: string, exit?: number, outputs?: Record<string, { size: number, sha256: string }>, error?: string }} DesktopJobStatus */

/** Where to get the desktop app. Every place that asks for it links here. */
export const INSTALL_URL = "https://librepaper.org/desktop-app.html";

/** What a feature call says in a plain browser. */
export const DESKTOP_ONLY_MESSAGE = m.client_desktop_only();

const UNREACHABLE_MESSAGE = m.client_unreachable();

// Feature routes and machine management routes, under the desktop base.
const LOCAL_BASE = "librepaper/local/";
const MANAGE_BASE = "companion/api/";

const POLL_FAST_MS = 500;
const POLL_SLOW_MS = 1000;
const POLL_SLOW_AFTER_MS = 10 * 1000;

function realWait(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function defaultDeps() {
  return {
    fetch: (input, init) => globalThis.fetch(input, init),
    now: () => Date.now(),
    wait: realWait,
    location: () => (typeof location !== "undefined" ? location : null),
    replaceHash(hash) {
      if (typeof history === "undefined" || typeof location === "undefined") return;
      const url = new URL(location.href);
      url.hash = hash;
      history.replaceState(null, "", url.href);
    },
  };
}

/** @type {DesktopDeps} */
let deps = defaultDeps();

export const _testing = {
  inject(overrides) {
    Object.assign(deps, overrides);
  },
  reset() {
    deps = defaultDeps();
    current = { project: null, origin: "" };
    capabilitiesCache = null;
  },
};

/** The desktop app's page global, or null in an ordinary browser.
 * @returns {{ base: string, version: string, zoom?: number, close?: "quit" | "tray", protocol?: { oldest: number, current: string } } | null} */
export function desktop() {
  return globalThis.window?.__LIBREPAPER_DESKTOP__ ?? null;
}

/** Whether this page and the desktop app can work together at all.
 * @returns {"ok" | "app_outdated" | "server_outdated"} */
export function negotiation() {
  return outcome(rangeOf(desktop()));
}

/** The sentence that says why the page and app cannot work together, or ""
 * when they can. @param {"ok" | "app_outdated" | "server_outdated"} state */
export function mismatchText(state) {
  if (state === "app_outdated") return m.desktopmismatch_app_outdated({ have: desktop()?.version ?? "" });
  if (state === "server_outdated") return m.desktopmismatch_server_outdated({ host: deps.location()?.host || "" });
  return "";
}

// Asks the desktop shell itself, not the local service, to do something only
// the shell can: the clipboard, the log folder, which server the app opens.
export async function shellAction(name, body) {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  const response = await fetch(`${shell.base}shell/${name}`, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.ok) return;
  let message = "";
  try { message = (await response.json())?.error || ""; } catch { /* no body */ }
  throw new Error(message || m.client_action_failed({ status: response.status }));
}

// Hands a PDF to the desktop shell, which writes it to a file and opens it in
// the system's own viewer (Skim, Okular, Evince, SumatraPDF...). The viewer
// keeps the file open and reloads it when it changes, so `open: false` rewrites
// the same file after a compile without opening another window.
export async function openPdfInSystemViewer(name, bytes, { open = true } = {}) {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  const response = await fetch(`${shell.base}shell/open-pdf?name=${encodeURIComponent(name)}&open=${open ? 1 : 0}`, {
    method: "POST",
    headers: { "content-type": "application/pdf" },
    body: bytes,
  });
  if (response.ok) return;
  let message = "";
  try { message = (await response.json())?.error || ""; } catch { /* no body */ }
  throw new Error(message || m.client_action_failed({ status: response.status }));
}

// Shows a system notification from the desktop app. The browser has none.
export async function notify(title, body) {
  await shellAction("notify", { title, body });
}

// The desktop app's own part of the diagnostics report, as text.
export async function desktopReport() {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  const response = await fetch(`${shell.base}shell/diagnostics-report`, { method: "POST" });
  if (response.ok) return String((await response.json())?.text ?? "");
  let message = "";
  try { message = (await response.json())?.error || ""; } catch { /* no body */ }
  throw new Error(message || m.client_action_failed({ status: response.status }));
}

// The LibrePaper server the desktop app opens by default. It is always offered,
// so nobody has to remember its address.
export const DEFAULT_SERVER = "https://app.librepaper.org";

function uniqueServers(list) {
  return [...new Set(list.filter((server) => typeof server === "string" && server))];
}

// The servers the desktop app can switch its window to, and the one it is on.
// An older desktop app has no such route, so any failure answers with this
// page's own origin and DEFAULT_SERVER.
export async function listServers() {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  const origin = deps.location()?.origin || "";
  let answer = null;
  try {
    const response = await fetch(`${shell.base}shell/servers`);
    if (response.ok) answer = await response.json();
  } catch { /* an older desktop app, or no answer: fall back below */ }
  if (!Array.isArray(answer?.servers)) {
    return { current: origin, servers: uniqueServers([origin, DEFAULT_SERVER]) };
  }
  return {
    current: typeof answer.current === "string" ? answer.current : null,
    servers: uniqueServers([...answer.servers, DEFAULT_SERVER]),
  };
}

// Points the desktop app's window at another server. The shell confirms with the
// person and then navigates the window itself, so there is nothing more to do here.
export async function switchServer(url) {
  await shellAction("server", { url });
}

// Asks the shell how the person can update it. "updater" means the shell's own
// dialog takes over, "package_manager" means the system's package manager does
// it, and "download" means the page opens INSTALL_URL. Any failure is "download".
/** @returns {Promise<"updater" | "package_manager" | "download">} */
export async function checkForUpdate() {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  if (!shell.protocol) return "download";
  try {
    const response = await fetch(`${shell.base}shell/check-update`, { method: "POST" });
    if (!response.ok) return "download";
    const via = (await response.json())?.via;
    return via === "updater" || via === "package_manager" ? via : "download";
  } catch {
    return "download";
  }
}

// The binding of a web project: the desktop app renders it in a workspace of
// its own, written from the files the browser sends with each job.
const HOSTED_BINDING = "hosted";

let current = { project: null, origin: "" };

/** @param {{ project?: string | null, origin?: string }} [options] */
export function configure({ project, origin } = {}) {
  current = {
    project: project !== undefined ? project : current.project,
    origin: origin !== undefined ? origin : current.origin,
  };
}

// -------------------------------------------------------------- wire helpers

/** The desktop global, or a `DesktopOnly` error in a plain browser. */
function requireDesktop() {
  const shell = desktop();
  if (!shell) throw named("DesktopOnly", DESKTOP_ONLY_MESSAGE);
  return shell;
}

// Refuses a feature or management call before anything is sent when the page
// and the app cannot work together, or when the app predates the call's route.
function gate(shell, since = "3.0.0") {
  const range = rangeOf(shell);
  const state = outcome(range);
  if (state !== "ok") {
    throw named("DesktopMismatch", mismatchText(state), { outcome: state });
  }
  if (!sinceMet(range, since)) {
    throw named("DesktopFeatureOutdated", m.desktopmismatch_feature_outdated());
  }
}

const unavailable = () => named("Unreachable", UNREACHABLE_MESSAGE);

async function sha256hex(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// The shell answers 502 with only an `error` when the local service cannot be
// reached, which is `Unreachable`. A 502 whose JSON body names a string
// `reason` is the local service answering a request that failed remotely (a
// Git fetch, pull, push or clone), so it is `Refused` like any other non-2xx.
// Any other non-2xx is `Refused`, carrying the service's own JSON `error`
// message when it gave one, plus its `status` and the parsed `body`.
async function throwOnFailure(response) {
  if (response.ok) return;
  let data = null;
  try {
    data = await response.clone().json();
  } catch { /* not a JSON body; keep the generic message */ }
  if (response.status === 502 && typeof data?.reason !== "string") throw unavailable();
  // An app from before the version check refuses a newer job in these words.
  if (isLegacy(desktop()) && typeof data?.error === "string" &&
      (data.error.startsWith("bad protocol 3 job description") || data.error.startsWith("unsupported protocol version"))) {
    throw named("DesktopMismatch", m.desktopmismatch_app_outdated({ have: desktop()?.version ?? "" }), { outcome: "app_outdated", status: response.status, body: data });
  }
  const message = typeof data?.error === "string"
    ? data.error
    : m.client_refused({ status: response.status });
  throw named("Refused", message, { status: response.status, body: data || {} });
}

/// The one place a feature request is sent to the desktop app. A network
/// failure or a 502 without a `reason` is `Unreachable`, any other non-2xx is
/// `Refused` with the service's own message when it gave one. Before sending,
/// `since` is the oldest app version the call needs; see `gate`.
/** @param {string} method @param {string} path @param {{ jsonBody?: unknown, formBody?: FormData, signal?: AbortSignal, since?: string, beforeFetch?: () => void }} [options] */
export async function send(method, path, { jsonBody, formBody, signal, since, beforeFetch } = {}) {
  const shell = requireDesktop();
  gate(shell, since);
  const headers = { Accept: "application/json" };
  let body;
  if (formBody !== undefined) {
    // WebKitGTK crashes the desktop app when a request through its URL
    // scheme carries a Blob, and a form's files are Blobs. The multipart body
    // is encoded here into plain bytes, with its boundary in the content type.
    const encoded = new Response(formBody);
    headers["Content-Type"] = encoded.headers.get("content-type") || "multipart/form-data";
    body = await encoded.arrayBuffer();
  } else if (jsonBody !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(jsonBody);
  }
  if (signal?.aborted) throw named("Canceled", "Canceled");
  beforeFetch?.();
  let response;
  try {
    response = await deps.fetch(shell.base + LOCAL_BASE + path, { method, mode: "cors", credentials: "omit", headers, body, signal });
  } catch {
    if (signal?.aborted) throw named("Canceled", "Canceled");
    throw unavailable();
  }
  await throwOnFailure(response);
  return response;
}

async function bytesOfResponse(response) {
  return new Uint8Array(await response.arrayBuffer());
}

/** Call a machine management route.
 * @param {string} path @param {{ method?: string, body?: unknown, since?: string }} [options] */
export async function manage(path, { method = "GET", body, since } = {}) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new TypeError("Invalid management path");
  }
  const shell = requireDesktop();
  gate(shell, since);
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await deps.fetch(`${shell.base}${MANAGE_BASE}${path.slice(1)}`, {
      method, mode: "cors", credentials: "omit", cache: "no-store", headers, body: payload,
    });
  } catch {
    throw unavailable();
  }
  if (response.status === 502) throw unavailable();
  if (response.status === 403) throw named("Refused", m.client_not_available_for_site(), { status: 403 });
  if (!response.ok) {
    let message = m.client_request_failed({ status: response.status });
    try {
      const data = await response.json();
      if (typeof data?.error === "string" && data.error) message = data.error;
    } catch { /* an empty or non-JSON error response has no detail */ }
    throw named("RequestFailed", message, { status: response.status });
  }
  if (response.status === 204) return null;
  const type = response.headers?.get?.("content-type") || "";
  return type.includes("json") ? response.json() : response.text();
}

// The desktop app's `--settings` argument opens the page with a
// `settings=local` fragment. The field is stripped from the address bar
// whatever it says. Returns whether Settings was requested.
export function intake() {
  const loc = deps.location();
  const hash = String(loc?.hash || "").replace(/^#/, "");
  if (!hash) return false;
  const params = new URLSearchParams(hash);
  if (params.get("settings") !== "local") return false;
  params.delete("settings");
  deps.replaceHash(params.toString());
  return true;
}

// The tools found on this computer, fetched once per page load. A rescan
// replaces the answer.
let capabilitiesCache = null;

export async function capabilities({ rescan = false } = {}) {
  if (capabilitiesCache && !rescan) return capabilitiesCache;
  const method = rescan ? "POST" : "GET";
  const path = rescan ? "capabilities/rescan" : "capabilities";
  const response = await send(method, path);
  capabilitiesCache = await response.json();
  return capabilitiesCache;
}

/** Forgets the tools found, so the next `capabilities()` asks the desktop app again. */
export function forgetCapabilities() {
  capabilitiesCache = null;
}

/** Search the running Zotero desktop library through the desktop app.
 * Results remain transient: this client does not place queries or metadata in
 * browser storage. */
export async function searchZotero(query) {
  const path = `zotero/search?${new URLSearchParams({ q: String(query || "") })}`;
  const response = await send("GET", path);
  return response.json();
}

/** Fetch one Zotero item as deterministic BibTeX. */
export async function zoteroItem(key) {
  const value = String(key || "");
  if (!/^[A-Za-z0-9]{1,32}$/.test(value)) throw named("InvalidRequest", "Invalid Zotero item key");
  const response = await send("GET", `zotero/items/${value}`);
  return response.json();
}

// -------------------------------------------------------------- multipart job bodies

function formOf(jobRequest, files) {
  const form = new FormData();
  form.append("job", new Blob([JSON.stringify(jobRequest)], { type: "application/json" }), "job.json");
  for (const [path, bytes] of files) {
    form.append("file", new Blob([toArrayBuffer(bytes)]), path);
  }
  return form;
}

function relativePath(path) {
  const value = String(path || "").replaceAll("\\", "/");
  const parts = value.split("/");
  if (!value || value.startsWith("/") || /^[A-Za-z]:/.test(value) ||
      /[\u0000-\u001f\u007f]/.test(value) || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`invalid project path: ${path}`);
  }
  return value;
}

function safeSha256(value, name = "digest") {
  const text = String(value || "");
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new Error(`invalid ${name}`);
  return text.toLowerCase();
}

function safeSize(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 64 * 1024 * 1024) {
    throw new Error("invalid file size");
  }
  return value;
}

// Turn a shared tree's `texts`/`assets` maps into `[relativePath, bytes]`
// pairs, validating and de-duplicating paths.
/** @param {Pick<DesktopTree, "texts" | "assets">} tree @returns {Array<[string, Uint8Array]>} */
function collectTreeFiles(tree) {
  const files = [];
  const seen = new Set();
  const add = (path, bytes) => {
    const safe = relativePath(path);
    if (seen.has(safe)) throw new Error(`duplicate project path: ${safe}`);
    seen.add(safe);
    files.push([safe, bytes]);
  };
  for (const [path, text] of Object.entries(tree?.texts || {})) add(path, bytesOf(text));
  for (const [path, bytes] of Object.entries(tree?.assets || {})) add(path, bytesOf(bytes));
  return files;
}

/** @param {Array<[string, Uint8Array]>} files @returns {Promise<ManifestFile[]>} */
async function manifestOf(files) {
  const manifest = [];
  for (const [path, bytes] of files) {
    manifest.push({ path, sha256: await sha256hex(bytes), size: bytes.byteLength });
  }
  return manifest;
}

// -------------------------------------------------------------- job polling

async function pollJob(id, signal, onStatus) {
  const start = deps.now();
  for (;;) {
    if (signal?.aborted) {
      throw named("Canceled", "Canceled");
    }
    const response = await send("GET", `jobs/${id}`, { signal });
    const status = await response.json();
    onStatus?.(status);
    if (status.status === "done" || status.status === "failed" || status.status === "canceled") return status;
    const waitMs = deps.now() - start > POLL_SLOW_AFTER_MS ? POLL_SLOW_MS : POLL_FAST_MS;
    await deps.wait(waitMs, signal);
  }
}

async function submitAndAwait(form, signal, since, onStatus, canExecute) {
  const submitted = await send("POST", "jobs", {
    formBody: form,
    since,
    beforeFetch: () => {
      if (signal?.aborted || (canExecute && !canExecute())) throw named("Canceled", "Canceled");
    },
    // Keep receiving the job ID if Stop is pressed after dispatch, so polling
    // can cancel the job that the desktop app received.
  }).then((r) => r.json());
  let status;
  try {
    status = await pollJob(submitted.id, signal, onStatus);
  } catch (error) {
    if (signal?.aborted) {
      await send("POST", `jobs/${submitted.id}/cancel`).catch(() => {});
    }
    throw error;
  }
  if (status.status === "canceled") {
    throw named("Canceled", "Canceled");
  }
  return { id: submitted.id, status };
}

/** @param {string} id @param {string} name @param {DesktopJobStatus} status */
async function fetchOutput(id, name, status) {
  if (!status.outputs?.[name]) return null;
  const response = await send("GET", `jobs/${id}/files/${encodeURIComponent(name)}`, { });
  return bytesOfResponse(response);
}

/** @param {string} id @param {string} name @param {DesktopJobStatus} status */
async function fetchVerifiedOutput(id, name, status) {
  const descriptor = status.outputs?.[name];
  if (!descriptor) return null;
  const expectedSize = safeSize(Number(descriptor.size));
  const expectedDigest = safeSha256(descriptor.sha256, `${name} output digest`);
  const bytes = await fetchOutput(id, name, status);
  if (!bytes || bytes.byteLength !== expectedSize) {
    throw named("Refused", m.client_wrong_size({ name }));
  }
  if (await sha256hex(bytes) !== expectedDigest) {
    throw named("Refused", m.client_wrong_digest({ name }));
  }
  return bytes;
}

// -------------------------------------------------------------- jobs

/** The outputs each format has a command for on this computer. */
export const LOCAL_OUTPUTS = Object.freeze({
  latex: Object.freeze(["pdf"]),
  typst: Object.freeze(["pdf", "html"]),
  markdown: Object.freeze(["html", "pdf", "docx"]),
  quarto: Object.freeze(["html", "pdf", "docx"]),
});

/** The key the desktop app files a renderer under. */
export const rendererKey = (format, output) => `${format}.${output}`;

// Typst jobs run through Calepin, and return its stored results, from 3.3.0.
const CALEPIN_SINCE = "3.3.0";

// Quarto's cache refresh came in 3.3.0.
const REFRESH_CACHE_SINCE = "3.3.0";

const TOOL_NAMES = { latex: "LaTeX", typst: "Typst", quarto: "Quarto", markdown: "Markdown" };

/** The last non-empty line of the output so far, short enough for a step. */
function lastLine(text) {
  const lines = text.split(/[\r\n]+/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (line) return line.length > 120 ? `${line.slice(0, 119)}…` : line;
  }
  return "";
}

/** @param {{ done: number, total: number, label: string, unit: string }} position */
function cellText({ done, total, label, unit }) {
  if (unit === "percent") {
    return label ? m.desktop_step_percent_labeled({ percent: done, label }) : m.desktop_step_percent({ percent: done });
  }
  return label ? m.desktop_step_cell_labeled({ done, total, label }) : m.desktop_step_cell({ done, total });
}

/** @param {string} path */
function stemOf(path) {
  const name = path.split("/").pop() || path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Render one document with the command the desktop app holds for its
 * format and output. The page sends a job and never a command. Resolves with
 * the result file, the SyncTeX file when the tool wrote one, the files a
 * Calepin run stored when there are any, and the log.
 * @param {{ job?: DesktopJob, tree: DesktopTree, format: string, output: string, entrypoint?: string }} input
 * @param {BuildCallbacks} [callbacks] */
export async function runRender({ job = {}, tree, format, output, entrypoint = "" }, { signal, onProgress, steps, canExecute } = {}) {
  const files = collectTreeFiles(tree);
  const manifest = await manifestOf(files);
  const request = {
    protocol: 3,
    project: current.project,
    origin: current.origin,
    snapshot: String(job.snapshot || ""),
    generation: Number.isFinite(job.generation) ? Math.max(0, Math.floor(job.generation)) : 0,
    format,
    output,
    entrypoint: relativePath(entrypoint || tree.main),
    binding_id: HOSTED_BINDING,
    manifest,
    options: {
      deadline_seconds: Number.isFinite(job.deadlineSeconds) ? Math.max(1, Math.floor(job.deadlineSeconds)) : 1200,
      ...(job.refreshCache ? { refresh_cache: true } : {}),
    },
    // Figures the document references that are not project files: the app
    // reads them from the Run directory after the run.
    ...(Array.isArray(job.wanted) && job.wanted.length ? { wanted: job.wanted.map(String) } : {}),
  };
  const scope = `local ${format}`;
  onProgress?.({ done: 0, total: 1, scope });
  const command = steps?.begin({ kind: "command", label: m.desktop_step_running({ tool: TOOL_NAMES[format] || format }) });
  /** @type {StepHandle | undefined} */
  let cell;
  let lastDetail = "";
  let lastCell = "";
  const onStatus = (status) => {
    const tail = typeof status?.log_tail === "string" ? status.log_tail : "";
    if (!tail) return;
    const detail = lastLine(tail);
    if (command && detail && detail !== lastDetail) {
      lastDetail = detail;
      command.update({ detail });
    }
    const position = steps ? cellProgress(tail, format) : null;
    if (position) {
      cell ??= steps?.begin({ kind: "cell", label: m.desktop_step_cell_label() });
      const text = cellText(position);
      if (text !== lastCell) {
        lastCell = text;
        cell?.update({ detail: text });
      }
    }
  };
  let finished;
  let log = null;
  let artifact, synctex, results;
  try {
    finished = await submitAndAwait(formOf(request, files), signal, format === "typst" ? CALEPIN_SINCE : job.refreshCache ? REFRESH_CACHE_SINCE : undefined, onStatus, canExecute);
    const { id, status } = finished;
    artifact = await fetchVerifiedOutput(id, "artifact", status);
    synctex = await fetchVerifiedOutput(id, "synctex", status);
    results = await fetchVerifiedOutput(id, "results", status);
    log = await fetchVerifiedOutput(id, "log", status);
  } catch (error) {
    cell?.end("failed");
    command?.end("failed");
    throw error;
  }
  const { status } = finished;
  const logText = log ? new TextDecoder().decode(log) : "";
  const succeeded = status.status === "done" && status.exit === 0 && artifact != null;
  cell?.end(succeeded ? "done" : "failed");
  command?.end(succeeded ? "done" : "failed", { log: logText, logName: `${stemOf(request.entrypoint)}.log` });
  onProgress?.({ done: 1, total: 1, scope });
  return {
    ok: succeeded,
    artifact,
    synctex,
    results,
    log: logText,
    exit: status.exit,
    error: status.error,
    notices: Array.isArray(status.notices) ? status.notices : [],
    provenance: { backend: "local", format, output },
  };
}

/* -------------------------------------------- Run directory */

// The folder a Quarto document's code runs in, kept by the desktop app for
// each project on this computer and never uploaded. Each call answers with
// `{ project, path, exists, suggested }`; `path` is null until one is chosen.
const RUN_DIRECTORY_SINCE = "3.2.0";
// `run-directory/has` came in 3.3.0.
const RUN_DIRECTORY_HAS_SINCE = "3.3.0";

/** @param {string} method @param {string} path @param {string} project */
async function runDirectoryCall(method, path, project) {
  const slug = String(project || "");
  const response = method === "GET"
    ? await send("GET", `${path}?${new URLSearchParams({ project: slug })}`, { since: RUN_DIRECTORY_SINCE })
    : await send("POST", path, { jsonBody: { project: slug }, since: RUN_DIRECTORY_SINCE });
  return response.json();
}

/** Where this project's code runs on this computer. @param {string} project */
export const runDirectory = (project) => runDirectoryCall("GET", "run-directory", project);

/** Which of `paths` the project's Run directory holds as usable figures; no
 * bytes come back. @param {string} project @param {string[]} paths
 * @returns {Promise<string[]>} */
export async function runDirectoryHas(project, paths) {
  const response = await send("POST", "run-directory/has", { jsonBody: { project: String(project || ""), paths: paths.map(String) }, since: RUN_DIRECTORY_HAS_SINCE });
  const body = await response.json();
  return Array.isArray(body?.present) ? body.present.filter((path) => typeof path === "string") : [];
}

/** Ask the desktop app to open its native folder chooser. @param {string} project */
export const chooseRunDirectory = (project) => runDirectoryCall("POST", "run-directory/choose", project);

/** Use the folder the desktop app suggests, creating it. @param {string} project */
export const useDefaultRunDirectory = (project) => runDirectoryCall("POST", "run-directory/default", project);

/** Change the command that renders one output. The desktop app shows the
 * whole command in its own dialog and refuses with 403 when the person
 * cancels. @param {string} key @param {{ command: string[], result: string }} record */
export async function setRenderer(key, { command, result }) {
  const response = await send("PUT", `renderers/${encodeURIComponent(key)}`, { jsonBody: { command, result } });
  return response.json();
}

/** Return one output to the built-in command. Needs no confirmation. */
export async function resetRenderer(key) {
  const response = await send("PUT", `renderers/${encodeURIComponent(key)}`, { jsonBody: { reset: true } });
  return response.json();
}

/* -------------------------------------------- Backups */

/** Read account-wide backup state from the desktop app. The account id
 * is the signed-in server account, never the currently open project. */
export async function backups(accountId) {
  const query = new URLSearchParams({ account: String(accountId || "") });
  const response = await send("GET", `backups?${query}`);
  return response.json();
}

/** Ask the desktop app to choose and retain a native backup destination. */
export async function chooseBackupFolder(accountId) {
  const response = await send("POST", "backups/folder", {
    jsonBody: { account_id: String(accountId || "") },
  });
  return response.json();
}

/** Authorize access through the signed-in browser. `approveCode` is the one
 * browser-server request; `stillCurrent` checks its account and UI scope. */
export async function authorizeBackups(accountId, approveCode, stillCurrent = () => true) {
  const response = await send("POST", "backups/authorize", {
    jsonBody: { account_id: String(accountId || "") },
  });
  const { user_code: userCode, authorization_id: authorizationId } = await response.json();
  if (!userCode || !authorizationId || !stillCurrent()) throw named("Canceled", m.client_scope_changed());
  await approveCode(userCode, stillCurrent);
  if (!stillCurrent()) throw named("Canceled", m.client_scope_changed());
  const completed = await send("POST", "backups/authorize/complete", {
    jsonBody: { account_id: String(accountId || ""), authorization_id: String(authorizationId) },
  });
  if (!stillCurrent()) throw named("Canceled", m.client_scope_changed());
  return completed.json();
}

/** Update account-wide backup scheduling. */
export async function updateBackups(accountId, { enabled, frequency_minutes }) {
  const response = await send("PUT", "backups", {
    jsonBody: { account_id: String(accountId || ""), enabled: Boolean(enabled), frequency_minutes },
  });
  return response.json();
}

/** Run an account-wide backup immediately. */
export async function runBackups(accountId) {
  const response = await send("POST", "backups/run", {
    jsonBody: { account_id: String(accountId || "") },
  });
  return response.json();
}

/* --------------------------------------------------- Connecting an agent */

/** One call to the desktop app's assistant surface, JSON in and
 * out. `agents`, `startAssistant`, `assistantStatus` and `stopAssistant` are
 * all this same shape; only the method, path and body differ. */
async function assistantCall(method, path, jsonBody) {
  const response = await send(method, path, jsonBody ? { jsonBody } : {});
  return response.json();
}

/** Which coding agents this computer has, and which documents are already
 * connected. The browser cannot read a PATH, so this is the only way the
 * sidebar can offer a real choice instead of setup instructions. */
export async function agents() {
  return assistantCall("GET", "agents");
}

/** Start the sidebar assistant, driving the chosen installed agent directly
 * against the document link. The link crosses loopback once, here, without
 * its key: the agent token carries the access, and no connection name, config
 * file, command line or transcript holds the key. */
export async function startAssistant({ link = "", conversation = "", chatToken = "", agentToken = "", agent = "", access = "" } = {}) {
  return assistantCall("POST", "assistant", {
    link: String(link || ""), conversation: String(conversation || ""),
    chat_token: String(chatToken || ""), agent_token: String(agentToken || ""), agent: String(agent || ""),
    access: String(access || ""),
  });
}

/** Replace the active runner's short-lived document grant. The browser calls
 * this while its own session remains active; the desktop app never receives a
 * browser cookie and the runner reads the current grant on reconnect. */
export async function renewAssistant({ link = "", conversation = "", agentToken = "" } = {}) {
  return assistantCall("POST", "assistant/renew", {
    link: String(link || ""), conversation: String(conversation || ""),
    agent_token: String(agentToken || ""),
  });
}

/** Whether the sidebar assistant is attached to this conversation. Not
 * running is an answer, not an error: it is the ordinary state before the
 * first start. Which agent and access level that is does not come back
 * here; the browser already remembers its own choice. */
export async function assistantStatus({ link = "", conversation = "" } = {}) {
  return assistantCall("POST", "assistant/status", { link: String(link || ""), conversation: String(conversation || "") });
}

/** Detach the sidebar assistant. Document changes already made are not
 * undone by stopping; only the attachment ends. */
export async function stopAssistant({ link = "", conversation = "" } = {}) {
  return assistantCall("POST", "assistant/stop", { link: String(link || ""), conversation: String(conversation || "") });
}

