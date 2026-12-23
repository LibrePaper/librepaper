import { dirname, relativePath } from "../completion/paths.js";

import { locale } from "../locale.js";
import { sha256Hex } from "../digest.js";
import { cachedDraft } from "./engine.js";
import { q2ResultsDraft } from "./q2-results.js";
import { rendererReady, rendererRequest } from "../renderer-client.js";

export const q2Worker = import.meta.env?.LP_Q2_WORKER || "";

export function q2VisualFormat(format) {
  return Boolean(q2Worker) && format === "quarto";
}

// The longest silence from a worker that has work: a download, a check of the
// module or a render that makes no progress for this long has hung.
const WORKER_TIMEOUT_MS = 120_000;
// How long a preview waits for a module that is still loading.
export const Q2_WAIT_MS = 3_000;

// An edit this long is taken to have changed what a render stopped on.
const SUBSTANTIAL_EDIT = 200;

const workerUrl = () => new URL(q2Worker, globalThis.location.href);
let loading = null;
// The main files a loaded Q2 stopped on during this page load, as they then read.
const stalls = new Map();
const stallKey = (project, main) => JSON.stringify([project, main]);

function stalledOn(project, { main, texts }) {
  const key = stallKey(project, main);
  const before = stalls.get(key);
  if (before === undefined) return false;
  const now = texts[main] ?? "";
  const length = Math.min(before.length, now.length);
  let start = 0, end = 0;
  while (start < length && before[start] === now[start]) start++;
  while (end < length - start && before.at(-1 - end) === now.at(-1 - end)) end++;
  if (Math.max(before.length, now.length) - start - end < SUBSTANTIAL_EDIT) return true;
  stalls.delete(key);
  return false;
}

/// A preview draft that does not wait for the module to load: after
/// `Q2_WAIT_MS` it resolves to null, for the older renderer to draw the page,
/// while the draft goes on for the next render. Only one draft waits for the
/// module, so later renders do not queue behind it. `signal` ends this wait and
/// not the compile, which other callers may share.
///
/// A null that comes from not waiting calls `onWait` with a promise of whether
/// another render can now use Q2. A file Q2 stopped on gives a plain null.
export async function q2PreviewDraft(project, tree, options = {}, signal = null, onWait = (_ready) => {}) {
  if (!q2Worker || stalledOn(project, tree)) return null;
  signal?.throwIfAborted();
  const ready = () => rendererReady(workerUrl().href);
  const loaded = ready();
  const later = draft => onWait(draft.then(page => Boolean(page) || ready(), () => ready()));
  if (!loaded && loading) {
    later(loading);
    return null;
  }
  const draft = q2Draft(project, tree, options);
  if (!loaded) {
    loading = draft;
    const done = () => { if (loading === draft) loading = null; };
    draft.then(done, done);
  }
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      settle(value);
    };
    const abort = () => finish(reject, signal.reason);
    // A module that has loaded by then is rendering, which has its own limit.
    const timer = loaded ? undefined : setTimeout(() => {
      if (ready()) return;
      later(draft);
      finish(resolve, null);
    }, Q2_WAIT_MS);
    signal?.addEventListener("abort", abort, { once: true });
    draft.then(page => finish(resolve, page), error => finish(reject, error));
  });
}

export async function q2Draft(project, tree, options = {}) {
  // Warming a file Q2 stopped on would only hang the worker again.
  if (options.background && stalledOn(project, tree)) return null;
  // A preview without its saved results is worse than the older renderer's,
  // which shows them.
  const page = await q2Page(project, tree, {
    ...options, preview: Boolean(options.preview && options.sanitize), requireResults: true,
  });
  const html = q2PreviewHtml(page, tree);
  return html && page?.shared ? options.sanitize(html) : html;
}

export async function q2Page(project, tree, options = {}) {
  if (!q2Worker) return null;
  const { main, digests, quartoResults } = tree;
  const texts = { ...tree.texts };
  // Preview can add run figures to assets. Only project files belong in Q2's VFS.
  const assets = Object.fromEntries(Object.entries(tree.assets ?? {}).filter(([path]) => Object.hasOwn(digests ?? {}, path)));
  const saved = quartoResults?.cells ? {
    cells: quartoResults.cells,
    inlines: quartoResults.inlines ?? null,
    note: quartoResults.note ?? "",
  } : null;
  // The identity is the worker's own URL. Its directory digest covers the
  // Quarto module's SHA-256, so the module address needs no place here.
  const input = results => async () => {
    const verified = {};
    try {
      for (const [path, bytes] of Object.entries(assets ?? {})) {
        const digest = digests?.[path];
        if (!(bytes instanceof Uint8Array) || !digest || await sha256Hex(bytes) !== digest) return null;
        verified[path] = digest;
      }
    } catch { return null; }
    return { worker: q2Worker, project, main, texts, digests: verified, results, resultLocale: results ? locale() : "" };
  };
  const build = results => cachedDraft(input(results), async () => {
    const draft = { main, texts, assets };
    const page = results
      ? await q2ResultsDraft({ ...draft, quartoResults: results }, renderTree => render(project, renderTree))
      : await render(project, draft);
    if (!page) return null;
    if (typeof page.html !== "string") return null;
    const { q2Map } = await import("./q2-map.js");
    const map = q2Map(page, draft);
    return { html: page.html, map: map ?? null, route: "quarto" };
  }, { ...options, private: Boolean(saved), retain: true });
  const page = await build(saved);
  // Results that cannot be placed leave Visual the draft without them, under
  // the key of a draft that never had any.
  if (page || !saved || options.requireResults || options.current?.() === false) return page;
  return build(null);
}

async function render(project, { main, texts, assets }) {
  const url = workerUrl();
  if (url.origin !== globalThis.location.origin) return null;
  const wasm = globalThis.LIBREPAPER_MODULES?.quarto;
  const request = tree => rendererRequest(url.href, "render", { tree, project, wasm },
    (href) => new Worker(href, { type: "module" }), { stallMs: WORKER_TIMEOUT_MS }).catch(error => {
    if (error.stalled) stalls.set(stallKey(project, main), texts[main] ?? "");
    throw error;
  });
  const tree = { main, texts, assets };
  try {
    return await request(tree);
  } catch (error) {
    if (!/\bQ-2-(?:3|55|56|62)\b/.test(error.message)) throw error;
    const { retryAttributeOrder, retryLegacyKnitr } = await import("./q2-compat.js");
    if (/\bQ-2-62\b/.test(error.message)) return retryLegacyKnitr(tree, request, error);
    return retryAttributeOrder(tree, request, error);
  }
}

export function q2PreviewHtml(page, tree) {
  if (!page?.html) return null;
  // The generated theme exists only in the worker VFS. Use the house CSS.
  const html = page.html.replace(/<link\b[^>]*href="\/\.quarto\/project-artifacts\/quarto\/quarto-theme-[^"]+\.css"[^>]*>/gi, "");
  return q2ProjectLinks(html, tree);
}

// Q2's generated HTML pages only exist in its virtual filesystem. A sibling
// .md and .qmd can both produce the same URL, so require a unique source.
const PROJECT_LINK = /<a href="\/\.quarto\/project-artifacts\/([^"?#<>]+)\.html(#[^"<>]*)?"/g;
export function q2ProjectLinks(html, { main, texts }) {
  const base = dirname(main);
  return html.replace(PROJECT_LINK, (link, path, fragment = "") => {
    let stem;
    try { stem = decodeURIComponent(path); } catch { return link; }
    const candidates = [stem + ".md", stem + ".qmd"].filter(file => Object.hasOwn(texts, file));
    if (candidates.length !== 1 || Object.hasOwn(texts, stem + ".html")) return link;
    const target = relativePath(base, candidates[0]).split("/").map(encodeURIComponent).join("/");
    return `<a href="${target}${fragment}"`;
  });
}
