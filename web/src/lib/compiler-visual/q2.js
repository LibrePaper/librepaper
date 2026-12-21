import { dirname, relativePath } from "../completion/paths.js";

import { locale } from "../locale.js";
import { sha256Hex } from "../digest.js";
import { cachedDraft } from "./engine.js";
import { q2ResultsDraft } from "./q2-results.js";
import { rendererRequest } from "../renderer-client.js";

// The worker and its pinned package ship only in LP_Q2 builds.
export const q2Worker = import.meta.env?.LP_Q2_WORKER || "";

export const q2Visual = Boolean(q2Worker && import.meta.env?.LP_Q2_VISUAL);

export function q2VisualFormat(format) {
  return q2Visual && format === "quarto";
}

export async function q2Draft(project, tree, options = {}) {
  const page = await q2Page(project, tree, {
    ...options, preview: Boolean(options.preview && options.sanitize),
  });
  const html = q2PreviewHtml(page, tree);
  return html && page?.shared ? options.sanitize(html) : html;
}

export async function q2Page(project, tree, options = {}) {
  if (!q2Worker) return null;
  const { main, digests, quartoResults } = tree;
  const texts = { ...tree.texts };
  // Preview can add run figures to assets. Only project files belong in Q2's VFS.
  const assets = q2Visual || quartoResults
    ? Object.fromEntries(Object.entries(tree.assets ?? {}).filter(([path]) => Object.hasOwn(digests ?? {}, path)))
    : tree.assets;
  const results = quartoResults?.cells ? {
    cells: quartoResults.cells,
    inlines: quartoResults.inlines ?? null,
    note: quartoResults.note ?? "",
  } : null;
  const input = async () => {
    const verified = {};
    try {
      for (const [path, bytes] of Object.entries(assets ?? {})) {
        const digest = digests?.[path];
        if (!(bytes instanceof Uint8Array) || !digest || await sha256Hex(bytes) !== digest) return null;
        verified[path] = digest;
      }
    } catch { return null; }
    return { worker: q2Worker, provenance: q2Visual, project, main, texts, digests: verified, results, resultLocale: results ? locale() : "" };
  };
  return cachedDraft(input, async () => {
    const draft = { main, texts, assets };
    const page = results
      ? await q2ResultsDraft({ ...draft, quartoResults: results }, renderTree => render(project, renderTree))
      : await render(project, draft);
    if (!page) return null;
    if (typeof page === "string") return { html: page };
    if (typeof page.html !== "string") return null;
    const { q2Map } = await import("./q2-map.js");
    const map = q2Map(page, draft);
    return { html: page.html, map: map ?? null, route: "markdown" };
  }, { ...options, private: Boolean(results), retain: true });
}

async function render(project, { main, texts, assets }) {
  const url = new URL(q2Worker, globalThis.location.href);
  if (url.origin !== globalThis.location.origin) return null;
  const request = tree => rendererRequest(url.href, "render", { tree, project },
    (href) => new Worker(href, { type: "module" }));
  const tree = { main, texts, assets };
  try {
    return await request(tree);
  } catch (error) {
    if (!q2Visual || !/\bQ-2-(?:3|55|56|62)\b/.test(error.message)) throw error;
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
