import { dirname, relativePath } from "../completion/paths.js";

import { sha256Hex } from "../digest.js";
import { cachedDraft } from "./engine.js";
import { q2ResultsDraft } from "./q2-results.js";
import { rendererRequest } from "../renderer-client.js";

// The worker and its pinned package ship only in LP_Q2 builds.
export const q2Worker = import.meta.env?.LP_Q2_WORKER || "";

export async function q2Draft(project, tree, options = {}) {
  const { main, assets, digests } = tree;
  if (tree.quartoResults) {
    // Preview's figure collector can add run output to assets. Only files
    // from the project snapshot belong in Q2's virtual filesystem.
    const projectAssets = Object.fromEntries(Object.entries(assets ?? {})
      .filter(([path]) => Object.hasOwn(digests ?? {}, path)));
    return q2ResultsDraft(tree, (renderTree) => render(project, { ...renderTree, assets: projectAssets }));
  }
  const texts = { ...tree.texts };
  const input = async () => {
    const verified = {};
    try {
      for (const [path, bytes] of Object.entries(assets ?? {})) {
        const digest = digests?.[path];
        if (!(bytes instanceof Uint8Array) || !digest || await sha256Hex(bytes) !== digest) return null;
        verified[path] = digest;
      }
    } catch { return null; }
    return { worker: q2Worker, main, texts, digests: verified };
  };
  const page = await cachedDraft(input, async () => {
    const html = await render(project, { main, texts, assets });
    return html ? { html } : null;
  }, { ...options, preview: Boolean(options.preview && options.sanitize) });
  return page?.shared ? options.sanitize(page.html) : page?.html ?? null;
}

async function render(project, { main, texts, assets }) {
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
