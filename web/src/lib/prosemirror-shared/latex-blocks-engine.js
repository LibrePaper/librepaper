// LaTeX blocks drawn in Visual mode: each allow-listed block is compiled as its
// own small document by the same LaTeXML engine the HTML preview uses.
//
// The compiler is loaded lazily so the editor graph does not pull in the LaTeX
// runtime until a LaTeX block is first drawn.
import { latexFragment } from "../prosemirror-v2/latex-blocks.js";

const CACHE_LIMIT = 500;
// Wrappers LaTeXML puts around a standalone document that are not block content.
const DOCUMENT_WRAPPERS = ".ltx_title_document, .ltx_authors, .ltx_date, .ltx_dates";
const MAIN = "main.tex";

let modules = null;
// The modules once they have loaded; null until then.
let loaded = null;
// The compiler and the preview's settings module, loaded once.
const loadModules = () => modules ??= Promise.all([import("../latex/html.js"), import("../latex.js")])
  .then(([html, latex]) => (loaded = { compile: html.compile, engineReady: html.engineReady, at: latex.at, settings: latex.settings }));

/**
 * FNV-1a over UTF-16 code units, as hex.
 * @param {string} text
 * @returns {string}
 */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

/**
 * JSON with object keys sorted, so equal settings give equal strings.
 * @param {unknown} value
 * @returns {string}
 */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The block's own content from a LaTeXML page: the article's children without
 * the document title, authors and date. Returns null when nothing is left.
 * @param {string} html
 * @returns {string | null}
 */
function blockContent(html) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const root = page.querySelector("article.ltx_document") ?? page.querySelector(".ltx_page_content") ?? page.body;
  for (const wrapper of root.querySelectorAll(DOCUMENT_WRAPPERS)) wrapper.remove();
  // LaTeXML marks failed commands and lost images in the content (its own
  // stylesheet names these classes too, so only elements count); such a block stays source.
  if (root.querySelector(".ltx_ERROR, .ltx_missing_image")) return null;
  const content = root.innerHTML.trim();
  return content || null;
}

/**
 * A renderer for LaTeX blocks of one document.
 *
 * Fragment compiles go to the compiler as protected jobs: a preview job never
 * replaces or coalesces them, and a preview cancel keeps them queued. This
 * renderer also keeps at most one fragment in the compiler's queue at a time,
 * so a preview waits behind one fragment at most.
 *
 * Results are cached under a key made of the fragment, the project texts it
 * compiles with, the engine base and the settings. A failure (null) is cached
 * under the same key, so it is retried only once one of those changes.
 *
 * @param {(() => {main?: string, texts?: Record<string, string>, assets?: Record<string, Uint8Array>} | null) | null} [project]
 *   Reads the project's files; its texts give the \input'ed files of the preamble.
 * @returns {{
 *   render: (documentSource: string, blockSource: string, options?: {signal?: AbortSignal, blockFrom?: number}) => Promise<string | null>,
 *   destroy: () => void,
 * }}
 */
export function createLatexBlockRenderer(project = null) {
  let destroyed = false;
  let chain = Promise.resolve();
  /** @type {Map<string, string | null>} */
  const cache = new Map();

  // The project getter returns a fresh texts object on every call, so the
  // fingerprint is kept per renderer and recomputed only when the texts change:
  // the last texts seen (main excluded), the main it was taken with, its print,
  // and a per-path hash reused while that path's text is unchanged.
  /** @type {Record<string, string> | null} */
  let lastTexts = null;
  let lastMain = undefined;
  let lastPrint = "";
  /** @type {Map<string, {text: string, hash: string}>} */
  const pathHashes = new Map();

  /**
   * Whether two texts snapshots have the same paths and the same string values.
   * @param {Record<string, string>} a
   * @param {Record<string, string>} b
   */
  const sameTexts = (a, b) => {
    if (Object.keys(a).length !== Object.keys(b).length) return false;
    for (const path of Object.keys(b)) {
      if (!Object.hasOwn(a, path) || a[path] !== b[path]) return false;
    }
    return true;
  };

  /**
   * A fingerprint of the project texts a fragment compiles with, excluding the
   * main file that the fragment replaces. Each path contributes its length and
   * FNV-1a hash, in sorted path order.
   * @param {Record<string, string> | undefined} texts
   * @param {string | undefined} main the project's main path
   * @returns {string}
   */
  function textsFingerprint(texts, main) {
    if (!texts) {
      lastTexts = null;
      return "";
    }
    /** @type {Record<string, string>} */
    const snapshot = {};
    for (const path of Object.keys(texts)) {
      if (path === main || path === MAIN) continue;
      snapshot[path] = String(texts[path] ?? "");
    }
    if (lastTexts && main === lastMain && sameTexts(lastTexts, snapshot)) return lastPrint;
    const parts = [];
    for (const path of Object.keys(snapshot).sort()) {
      const text = snapshot[path];
      let entry = pathHashes.get(path);
      if (!entry || entry.text !== text) {
        entry = { text, hash: fnv1a(text) };
        pathHashes.set(path, entry);
      }
      parts.push(JSON.stringify([path, text.length, entry.hash]));
    }
    for (const path of pathHashes.keys()) {
      if (!Object.hasOwn(snapshot, path)) pathHashes.delete(path);
    }
    lastTexts = snapshot;
    lastMain = main;
    lastPrint = parts.join("\n");
    return lastPrint;
  }

  const remember = (key, html) => {
    cache.delete(key);
    cache.set(key, html);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return html;
  };

  // The project snapshot a fragment compiles with, and the cache key built from it.
  function plan(frag, { at, settings }) {
    const tree = project?.() ?? null;
    const key = JSON.stringify([
      frag.key,
      textsFingerprint(tree?.texts, tree?.main),
      stableJson(at()),
      stableJson(settings()),
    ]);
    return { tree, key };
  }

  // undefined: the fragment was dropped (aborted or destroyed) and is not cached.
  // Otherwise { key, html }, where html is null for a failed compile.
  async function compileFragment(frag, signal) {
    if (destroyed || signal?.aborted) return undefined;
    const mods = await loadModules();
    const { tree, key } = plan(frag, mods);
    if (cache.has(key)) return { key, html: cache.get(key) };
    const { compile, engineReady, at, settings } = mods;
    // Wait for the preview to start LaTeXML: a PDF preview never does, and the block stays source.
    await Promise.race([engineReady(), new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }))]);
    if (destroyed || signal?.aborted) return undefined;
    const texts = { ...tree?.texts };
    // The real main is replaced by the fragment; \input'ed files stay visible.
    if (tree?.main) delete texts[tree.main];
    const result = await compile(
      { main: MAIN, texts: { ...texts, [MAIN]: frag.source }, assets: {} },
      { base: at(), settings: settings(), signal, protected: true, warm: true },
    );
    if (destroyed || signal?.aborted) return undefined;
    const html = result?.ok && typeof result.html === "string" ? result.html : "";
    return { key, html: html ? blockContent(html) : null };
  }

  return {
    async render(documentSource, blockSource, { signal, blockFrom } = {}) {
      const frag = latexFragment(documentSource, blockSource, { blockFrom });
      if (!frag) return null;
      // Synchronous fast path once the modules are loaded.
      if (loaded) {
        const { key } = plan(frag, loaded);
        if (cache.has(key)) return remember(key, cache.get(key));
      }
      if (destroyed || signal?.aborted) return null;
      const run = chain.then(() => compileFragment(frag, signal));
      chain = run.then(() => {}, () => {});
      let result;
      try {
        result = await run;
      } catch {
        // An aborted or superseded compile is not a verdict on the block.
        return null;
      }
      if (result === undefined) return null;
      return remember(result.key, result.html);
    },
    destroy() {
      destroyed = true;
      cache.clear();
      pathHashes.clear();
      lastTexts = null;
    },
  };
}
