import { dirname, relativePath } from "../completion/paths.js";

import { rendererRequest } from "../renderer-client.js";

// The worker and its pinned package ship only in LP_Q2 builds.
export const q2Worker = import.meta.env?.LP_Q2_WORKER || "";

export async function q2Draft(project, { main, texts, assets }) {
  const url = new URL(q2Worker, globalThis.location.href);
  if (url.origin !== globalThis.location.origin) return null;
  const html = await rendererRequest(url.href, "render", { tree: { main, texts, assets }, project },
    (href) => new Worker(href, { type: "module" }));
  if (!html || typeof html !== "string") return null;
  // The generated theme exists only in the worker VFS. Use the house CSS.
  const page = html.replace(/<link\b[^>]*href="\/\.quarto\/project-artifacts\/quarto\/quarto-theme-[^"]+\.css"[^>]*>/gi, "");
  return q2ProjectLinks(page, { main, texts });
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
