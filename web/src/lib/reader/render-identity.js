import { captureRenderMaps } from "../render-tree.js";

import { compilerEnabled } from "../compiler-visual/engine.js";
import { q2Worker } from "../compiler-visual/q2.js";
import { previewFormatOf } from "../formats.js";

// The module address the page holds for a name, or "".
const moduleOf = (name) => globalThis.LIBREPAPER_MODULES?.[name] ?? "";

// Isolate pages by compiler version both on first paint and on subsequent in-memory hits.
export function previewScope(path) {
  const format = previewFormatOf(path);
  if (format === "quarto") return q2Worker ? q2Worker + "|" : "";
  if (!compilerEnabled(format)) return "";
  // Same identity as the compiler input: markdown may use the citations module.
  // HTML uses no module, so its scope is empty; only the first-paint key reads it.
  const identity = format === "latex" ? import.meta.env?.LP_OXIDE?.root
    : format === "markdown" ? moduleOf("markdown") + "|" + moduleOf("citations")
    : moduleOf(format);
  return identity ? identity + "|" : "";
}

// Capture before asynchronous figure collection. Keep binary assets shared.
export function captureRenderInput({ facts, tree, format, htmlPreview, markdownPdf }) {
  const saved = facts.runResults?.path === tree.main ? { ...facts.runResults } : null;
  if (saved?.files) saved.files = [...saved.files];
  const capturedTree = { ...tree, ...captureRenderMaps(tree) };
  capturedTree.quartoResults = format === "quarto" && saved?.cells
    ? { cells: saved.cells.map((x) => x && typeof x === "object" ? { ...x } : x), inlines: saved.inlines?.map((x) => x && typeof x === "object" ? { ...x } : x) ?? null, note: saved.note } : null;
  capturedTree.calepinResults = format === "typst" && saved?.files ? { files: saved.files } : null;
  const buildPreferences = Object.freeze({ ...facts.buildPreferences });
  const runDirectoryHas = Object.freeze([...(facts.runDirectoryHas ?? [])].sort());
  const strictSource = format === "quarto" || (format === "latex" && !(htmlPreview && facts.latexContinuous));
  const scope = previewScope(tree.main);
  const input = { tree: capturedTree, main: tree.main, format, htmlPreview, markdownPdf,
    navigation: facts.navigation, source: facts.source, projectDigest: facts.projectDigest || "",
    buildPreferences, localExecution: facts.localExecution, runDirectory: facts.runDirectory ?? "",
    runResults: saved, runDirectoryHas, strictSource,
    viewerPage: facts.viewerPage, latexContinuous: facts.latexContinuous,
    slot: format === "latex" && htmlPreview ? `html\0${tree.main}` : tree.main };
  return Object.freeze({ ...input, keyOf(identity) {
    return scope + JSON.stringify([identity, format, htmlPreview, markdownPdf, buildPreferences,
      input.localExecution, input.runDirectory, saved?.updatedAt ?? "", runDirectoryHas]);
  } });
}
