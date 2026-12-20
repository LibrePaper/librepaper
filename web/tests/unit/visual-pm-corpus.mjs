import assert from "node:assert/strict";
import { test } from "node:test";
import { planEdit } from "../../src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../src/lib/prosemirror-v2/parse.js";
import { projection, visibleText } from "../../src/lib/prosemirror-v2/projection.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";
import { loadCorpus, readCorpusSource, selectedEntries } from "../helpers/visual-tokens.mjs";

const entries = selectedEntries(loadCorpus()).filter(entry => entry.language !== "markdown");
if (entries.some(entry => entry.language === "org")) await loadOrgSyntaxForTests();
if (entries.some(entry => entry.language === "typst")) await loadTypstSyntaxForTests();

function assertRange({ from, to }, length, description) {
  assert.ok(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to && to <= length,
    `${description} has invalid range [${from}, ${to}) for length ${length}`);
}

for (const entry of entries) {
  test(`Visual PM corpus: ${entry.path}`, () => {
    const source = readCorpusSource(entry);
    const snapshot = parseDocument(source, entry.language);
    const { doc, objects, visualFields } = projection(snapshot);
    assert.ok(doc.childCount > 0);

    for (const { field, range } of visualFields) {
      assertRange(field, source.length, field.id);
      assert.equal(source.slice(field.from, field.to), field.text, field.id);
      assertRange(range, doc.content.size, field.id);
      assert.equal(doc.textBetween(range.from, range.to), visibleText(field), field.id);
    }
    for (const [id, range] of objects) assertRange(range, source.length, id);
    doc.descendants(node => {
      if (node.attrs.owner != null) assert.ok(objects.has(node.attrs.owner));
      if (node.attrs.source != null) assert.ok(objects.has(node.attrs.source));
      if (node.type.name === "figure") {
        const { from, to } = objects.get(node.attrs.owner);
        assert.equal(node.attrs.raw, source.slice(from, to));
      }
    });
    assert.ok(objects.size || visualFields.some(({ field }) => field.text.trim()),
      "the fixture projects editable text or a protected source object");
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

  test("Visual Org projects the corpus figure and edits the caption in place", () => {
    const snapshot = parseDocument(readCorpusSource(orgEdge), "org");
    const { doc } = projection(snapshot);
    const figures = [];
    doc.descendants(node => {
      if (node.type.name === "figure") figures.push(node);
    });
    const figure = figures.find(node => node.attrs.image?.path === "images/plot.png");
    assert.ok(figure);
    assert.equal(figure.textContent, "A captioned figure");
    const field = snapshot.fields.find(field => field.text === figure.textContent);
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
