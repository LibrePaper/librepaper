import { captureRenderMaps } from "../render-tree.js";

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
  const input = { tree: capturedTree, main: tree.main, format, htmlPreview, markdownPdf,
    navigation: facts.navigation, source: facts.source, projectDigest: facts.projectDigest || "",
    buildPreferences, localExecution: facts.localExecution, runDirectory: facts.runDirectory ?? "",
    runResults: saved, runDirectoryHas, strictSource,
    viewerPage: facts.viewerPage, latexContinuous: facts.latexContinuous,
    slot: format === "latex" && htmlPreview ? `html\0${tree.main}` : tree.main };
  return Object.freeze({ ...input, keyOf(identity) {
    return JSON.stringify([identity, format, htmlPreview, markdownPdf, buildPreferences,
      input.localExecution, input.runDirectory, saved?.updatedAt ?? "", runDirectoryHas]);
  } });
}
