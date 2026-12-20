import assert from "node:assert/strict";
import { captureRenderInput } from "../../src/lib/reader/render-identity.js";

const prefs = { backend: "browser", output: "html" };
const texts = { "paper.qmd": "draft" };
const digests = { "fig.png": "digest-a" };
const results = { path: "paper.qmd", updatedAt: "run-a", cells: [{ output: "old" }], files: [] };
const availability = new Set(["fig.png"]);
const facts = { navigation: 3, source: 12, projectDigest: "project-a", buildPreferences: prefs,
  localExecution: false, runDirectory: "/run", runResults: results, runDirectoryHas: availability };
const input = captureRenderInput({ ticket: 8, facts, format: "quarto",
  tree: { main: "paper.qmd", texts, digests }, htmlPreview: false, markdownPdf: false });
const key = input.keyOf("identity-a");
facts.localExecution = true;
prefs.output = "pdf";
texts["paper.qmd"] = "edited";
digests["fig.png"] = "digest-b";
results.cells[0].output = "changed";
availability.add("new.png");
assert.equal(input.tree.texts["paper.qmd"], "draft");
assert.equal(input.tree.digests["fig.png"], "digest-a");
assert.equal(input.buildPreferences.output, "html");
assert.equal(input.tree.quartoResults.cells[0].output, "old");
assert.deepEqual(input.runDirectoryHas, ["fig.png"]);
assert.equal(input.slot, "paper.qmd");
assert.equal(input.keyOf("identity-a"), key);
assert.notEqual(input.keyOf("identity-b"), key);
assert.equal(input.strictSource, true);
for (const [htmlPreview, latexContinuous, strict] of [[false,true,true],[true,false,true],[true,true,false]]) {
  const latex = captureRenderInput({ facts: { ...facts, latexContinuous }, format: "latex",
    tree: { main: "main.tex", texts: {}, digests: {} }, htmlPreview, markdownPdf: false });
  assert.equal(latex.strictSource, strict);
}

const unrelated = captureRenderInput({ ticket: 9, facts: { ...facts, runResults: { path: "other.qmd", updatedAt: "run-b" } },
  tree: { main: "paper.qmd", texts: {}, digests: {} }, format: "typst", htmlPreview: false, markdownPdf: false });
assert.equal(unrelated.runResults, null);
