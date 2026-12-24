import assert from "node:assert/strict";
import { test } from "node:test";
import { planEdit } from "../../src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";
import { fillTemplate } from "../../src/lib/starter.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";
import { loadCorpus, readCorpusSource, selectedEntries } from "../helpers/visual-tokens.mjs";

const blankMarkdownPath = "web/src/templates/blank/markdown/main.md";
const blankMarkdownTitle = "Field Notes";
const markdownExamples = new Map([
  ["docs/examples/tutorial-markdown/librepaper.md", "Welcome to LibrePaper. Edit this sentence in the browser"],
  ["docs/examples/tutorial-markdown/todo.md", "Tasks are ordinary Markdown list items with a box."],
  ["docs/examples/tutorial-markdown/sections/rendering.md", "Where rendering happens"],
  ["web/src/templates/article/markdown/main.md", "This is an abstract of your research."],
  [blankMarkdownPath, blankMarkdownTitle],
  ["web/src/templates/homework/markdown/main.md", "Solve the following equation:"],
  ["web/src/templates/letter/markdown/main.md", "I am writing to you regarding the matter discussed above."],
  ["web/src/templates/todo/markdown/main.md", "Click a box to cycle its state."],
]);
const entries = selectedEntries([
  ...loadCorpus(),
  ...Array.from(markdownExamples.keys(), path => ({ language: "markdown", path })),
]);
if (entries.some(entry => entry.language === "org")) await loadOrgSyntaxForTests();
if (entries.some(entry => entry.language === "typst")) await loadTypstSyntaxForTests();

// Representative prose shared by the paired templates. Keep package-specific
// setup and intentionally opaque fixtures covered by the range checks below.
const templateProse = new Map([
  ["article/main", "This paper asks how much a simple model can recover"],
  ["book/chapters/01-introduction", "This chapter sets out the question the book answers"],
  ["book/chapters/02-methods", "This chapter describes the estimators and the assumptions behind them"],
  ["book/chapters/03-results", "This chapter reports the simulation results"],
  ["book/chapters/appendix", "This appendix derives the variance"],
  ["handout/main", "By the end of this handout you should be able to"],
  ["tufte/main", "Every mark on a page should earn its place"],
]);
const editableExamples = new Map([
  ...markdownExamples,
  ["docs/examples/tutorial-quarto/librepaper.qmd", "Welcome to LibrePaper. Edit this sentence in the browser"],
  ["docs/examples/tutorial-quarto/sections/rendering.qmd", "Where rendering happens"],
  ["web/src/templates/article/quarto/main.qmd", "This paper asks how much a simple model can recover from a randomized experiment."],
  ["web/src/templates/blank/quarto/main.qmd", "Your content here."],
  ["web/src/templates/homework/quarto/main.qmd", "Show your work step by step."],
  ["web/tests/fixtures/quarto/r.qmd", "This example is editable as Quarto source."],
  ["web/tests/fixtures/visual-tokens/edge/edge.md", "Heading three"],
  ["docs/examples/tutorial-latex/librepaper.tex", "Welcome to LibrePaper. Edit this sentence in the browser"],
  ["docs/examples/tutorial-typst/librepaper.typ", "Welcome to LibrePaper. Edit this sentence in the browser"],
  ["web/src/templates/blank/latex/main.tex", "Your content here."],
  ["web/src/templates/blank/org/main.org", "Write here."],
  ["web/src/templates/book/latex/main.tex", "This book collects the chapters of a single project"],
  ["web/src/templates/letter/typst/main.typ", "Thank you for your invitation to speak"],
  ["web/src/templates/slides/typst/main.typ", "Survey response rates have fallen for two decades."],
  ["web/tests/fixtures/typst-corpus/paper.typ", "This fixture exercises imported definitions"],
]);

function assertEditableSnippet(source, fields, snippet) {
  const from = source.indexOf(snippet);
  assert.notEqual(from, -1, `fixture no longer contains "${snippet}"`);
  const to = from + snippet.length;
  let coveredTo = from;
  for (const field of fields) {
    if (field.from > coveredTo) break;
    coveredTo = Math.max(coveredTo, field.to);
    if (coveredTo >= to) return;
  }
  assert.fail(`"${snippet}" must be represented by parsed source fields`);
}

for (const entry of entries) {
  test(`Visual PM corpus: ${entry.path}`, () => {
    const raw = readCorpusSource(entry);
    const format = entry.path.endsWith(".qmd") ? "quarto" : entry.language;
    const source = entry.path === blankMarkdownPath
      ? fillTemplate([{ path: entry.path, text: raw }], format, { title: blankMarkdownTitle })[0].text
      : raw;
    const snapshot = parseDocument(source, format);
    assert.ok(snapshot.blocks.length > 0);
    for (const field of snapshot.fields) {
      assert.ok(Number.isInteger(field.from) && Number.isInteger(field.to) && field.from >= 0 && field.from <= field.to && field.to <= source.length,
        `${field.id} has an invalid source range`);
      assert.equal(source.slice(field.from, field.to), field.text, field.id);
    }
    const template = /^web\/src\/templates\/([^/]+)\/(?:latex|typst)\/(.+)\.(?:tex|typ)$/.exec(entry.path);
    const snippet = editableExamples.get(entry.path) ?? (template && templateProse.get(`${template[1]}/${template[2]}`));
    if (snippet) assertEditableSnippet(source, snapshot.fields, snippet);
  });
}

function assertEdit(snapshot, field, replacement) {
  assert.ok(field, "editable field");
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: replacement });
  const { source } = snapshot;
  assert.equal(plan?.source, source.slice(0, field.from) + replacement + source.slice(field.to));
}

const orgEdge = entries.find(entry => entry.path.endsWith("/edge/edge.org"));
if (orgEdge) {
  test("Visual Org edits a corpus table cell without changing the row or formula", () => {
    const snapshot = parseDocument(readCorpusSource(orgEdge), "org");
    const field = snapshot.fields.find(field => field.kind === "cell" && field.text === "alpha");
    assertEdit(snapshot, field, "gamma");
  });

  test("Visual Org edits a figure caption in place", () => {
    const snapshot = parseDocument(readCorpusSource(orgEdge), "org");
    const field = snapshot.fields.find(field => field.text === "A captioned figure");
    assertEdit(snapshot, field, "An updated caption");
  });
}

const typstEdge = entries.find(entry => entry.path.endsWith("/edge/edge.typ"));
if (typstEdge) {
  test("Visual Typst preserves native emphasis delimiters when editing corpus prose", () => {
    const snapshot = parseDocument(readCorpusSource(typstEdge), "typst");
    const field = snapshot.fields.find(field => field.text === "strong text");
    assert.deepEqual(field?.marks, ["strong"]);
    assertEdit(snapshot, field, "stronger text");
  });
}

const latexEdge = entries.find(entry => entry.path.endsWith("/edge/edge.tex"));
if (latexEdge) {
  test("Visual LaTeX edits a starred section title without changing its command", () => {
    const snapshot = parseDocument(readCorpusSource(latexEdge), "latex");
    const field = snapshot.fields.find(field => field.kind === "heading" && field.text === "Unnumbered");
    assertEdit(snapshot, field, "An unnumbered heading");
  });
}

const markdownEdge = entries.find(entry => entry.path.endsWith("/edge/edge.md"));
if (markdownEdge) {
  test("Visual Markdown edits a corpus table cell without changing its alignment markers", () => {
    const snapshot = parseDocument(readCorpusSource(markdownEdge), "markdown");
    const field = snapshot.fields.find(field => field.kind === "cell" && field.text === "alpha");
    assertEdit(snapshot, field, "gamma");
  });

  test("Visual Org edits a figure caption in place", () => {
    const snapshot = parseDocument(readCorpusSource(orgEdge), "org");
    const field = snapshot.fields.find(field => field.text === "A captioned figure");
    assertEdit(snapshot, field, "An updated caption");
  });
}

const quartoR = entries.find(entry => entry.path === "web/tests/fixtures/quarto/r.qmd");
if (quartoR) {
  test("Visual Quarto edits an R figure caption without changing its cell", () => {
    const snapshot = parseDocument(readCorpusSource(quartoR), "quarto");
    const field = snapshot.fields.find(field => field.caption && field.text === "The original sequence.");
    assertEdit(snapshot, field, "The measured sequence.");
  });
}
