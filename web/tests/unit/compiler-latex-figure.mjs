import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { latexFigures } from "../../src/lib/compiler-visual/latex-figure.js";

const tutorial = readFileSync(new URL("../../../docs/examples/tutorial-latex/librepaper.tex", import.meta.url), "utf8");
const captionText = "The LibrePaper icon, loaded from the project.";
const file = "librepaper.tex";

function rendering(imageCount = 1) {
  const figure = {
    closest: selector => selector === ".ltx_figure" ? figure : null,
    querySelectorAll: selector => selector === "img.ltx_graphics" ? images : [],
  };
  const images = Array.from({ length: imageCount }, () => ({ closest: figure.closest }));
  const caption = {
    closest: selector => selector === "figcaption,.ltx_caption" ? caption : figure.closest(selector),
  };
  return { images, node: { parentElement: caption } };
}

function fixture(source = tutorial, imageCount = 1) {
  const { images, node } = rendering(imageCount);
  const from = source.indexOf(captionText), to = from + captionText.length;
  const project = { main: file, texts: { [file]: source } };
  const run = { file, from, to, editable: true };
  const runs = new Map([[node, [run]]]);
  return { images, project, runs, run, node };
}

test("locates the complete native LaTeX figure from the tutorial caption", () => {
  const { images, project, runs } = fixture();
  const from = tutorial.indexOf("\\begin{figure}"), to = tutorial.indexOf("\\end{figure}") + "\\end{figure}".length;
  assert.deepEqual(latexFigures(project, runs)(images[0]), { file, from, to });
});

test("rejects unsupported image layouts, read-only runs and foreign provenance", () => {
  const multipleImages = fixture(tutorial, 2);
  assert.equal(latexFigures(multipleImages.project, multipleImages.runs)(multipleImages.images[0]), false);
  const multipleGraphics = tutorial.replace("  \\caption", "  \\includegraphics{other.png}\n  \\caption");
  const unsupported = fixture(multipleGraphics);
  assert.equal(latexFigures(unsupported.project, unsupported.runs)(unsupported.images[0]), false);
  const { images, project, runs, run } = fixture();
  run.editable = false;
  assert.equal(latexFigures(project, runs)(images[0]), false);
  run.editable = true;
  run.file = "other.tex";
  assert.equal(latexFigures(project, runs)(images[0]), false);
});

test("rejects multiple rendered captions claiming the same source figure", () => {
  const { images, project, runs, run } = fixture();
  const copy = rendering();
  runs.set(copy.node, [{ ...run, from: run.from + 4 }]);
  const locate = latexFigures(project, runs);
  assert.equal(locate(images[0]), false);
  assert.equal(locate(copy.images[0]), false);
});
