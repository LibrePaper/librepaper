import { render } from "../../../src/lib/renderers.js";
import * as latex from "../../../src/lib/latex.js";

/** Render a corpus tree through the application's real browser renderer. */
export async function renderPreview(tree, format) {
  const globals = globalThis;
  if (format === "latex") {
    const base = globals.corpusLatexBase;
    if (!base) return { html: null, sources: [], ok: false, diagnostics: [], failure: { kind: "unavailable", message: "corpusLatexBase is not configured" } };
    latex.at(base);
  }
  try {
    const result = await render(tree, tree.main, {
      format: "html",
      ...(format === "latex" ? {} : { configuration: { modules: globals.LIBREPAPER_MODULES || {} } }),
    });
    return { ...result, sources: result?.sources || [], ok: result?.ok !== false };
  } catch (error) {
    return { html: null, sources: [], ok: false, diagnostics: [], failure: { kind: "renderer", message: error?.message || String(error) } };
  }
}

/** Reduce a render to a stable corpus status without retaining its HTML. */
export function summarizePreview(result) {
  const html = String(result?.html || "");
  const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
  // Typst emits this notice on every HTML export, including empty documents.
  const relevant = diagnostics.filter(item => !/^html export is under active development/i.test(item.message));
  const messages = relevant.map(item => item.message || "").filter(Boolean);
  const detail = [...messages, result?.failure?.message].filter(Boolean).join("\n");
  const missing = /file not found|couldn't find bibliography|can't find TeX file|could not (?:find|open) (?:file|image)|does not contain a bibliography|missing (?:image|file)|cannot find (?:file|image)/i.test(detail);
  const parsed = html ? new DOMParser().parseFromString(html, "text/html") : null;
  const errorBlocks = parsed?.querySelectorAll(".ltx_ERROR").length || 0;
  const missingImages = parsed?.querySelectorAll(".ltx_missing_image").length || 0;
  const latexError = errorBlocks > 0;
  let status = "ok";
  if (!html && result?.failure?.kind === "unavailable") status = "unavailable";
  else if (/can't find binding or file|package not found|no renderer|renderer.*(?:unavailable|missing)|failed to fetch|networkerror/i.test(detail)) status = "dependency";
  else if (missing || missingImages > 0) status = "missing-input";
  else if (result?.ok === false || !html) status = "error";
  else if (latexError) status = "degraded";
  else if (relevant.some(item => ["warning", "error"].includes(item.severity))) status = "degraded";
  const empty = Boolean(parsed && !parsed.body.textContent.trim() && !parsed.body.querySelector("svg,img,math,canvas,video"));
  if (empty && status === "ok") status = "degraded";
  const reason = relevant.find(item => item.severity === "error")?.message || messages[0];
  const diagnostic = (empty ? "Empty HTML body" : missingImages ? "Missing images" : result?.failure?.message || reason ||
    (latexError ? "LaTeXML produced an error block" : "")).replace(/\s+/g, " ").slice(0, 180);
  return { status, hasHtml: Boolean(html), empty, diagnostic, errorBlocks, missingImages, sourceCount: result?.sources?.length || 0 };
}
