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
// The compiler and the preview's settings module, loaded once.
const loadModules = () => modules ??= Promise.all([import("../latex/html.js"), import("../latex.js")])
  .then(([html, latex]) => ({ compile: html.compile, engineReady: html.engineReady, at: latex.at, settings: latex.settings }));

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

  const remember = (key, html) => {
    cache.delete(key);
    cache.set(key, html);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return html;
  };

  // undefined: the fragment was dropped (aborted or destroyed) and is not cached.
  async function compileFragment(frag, signal) {
    if (destroyed || signal?.aborted) return undefined;
    const { compile, engineReady, at, settings } = await loadModules();
    // Wait for the preview to start LaTeXML: a PDF preview never does, and the block stays source.
    await Promise.race([engineReady(), new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }))]);
    if (destroyed || signal?.aborted) return undefined;
    const tree = project?.() ?? null;
    const texts = { ...tree?.texts };
    // The real main is replaced by the fragment; \input'ed files stay visible.
    if (tree?.main) delete texts[tree.main];
    const result = await compile(
      { main: MAIN, texts: { ...texts, [MAIN]: frag.source }, assets: {} },
      { base: at(), settings: settings(), signal, protected: true, warm: true },
    );
    if (destroyed || signal?.aborted) return undefined;
    const html = result?.ok && typeof result.html === "string" ? result.html : "";
    if (!html) return null;
    return blockContent(html);
  }

  return {
    async render(documentSource, blockSource, { signal, blockFrom } = {}) {
      const frag = latexFragment(documentSource, blockSource, { blockFrom });
      if (!frag) return null;
      if (cache.has(frag.key)) return remember(frag.key, cache.get(frag.key));
      if (destroyed || signal?.aborted) return null;
      const run = chain.then(() => compileFragment(frag, signal));
      chain = run.then(() => {}, () => {});
      let html;
      try {
        html = await run;
      } catch {
        // An aborted or superseded compile is not a verdict on the block.
        return null;
      }
      if (html === undefined) return null;
      return remember(frag.key, html);
    },
    destroy() {
      destroyed = true;
      cache.clear();
    },
  };
}
