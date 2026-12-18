import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { escapeNativeText } from "../../web/src/lib/prosemirror-shared/native.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixtureSource = id => {
  const item = fixtures.find(entry => entry.id === id);
  assert.ok(item, id);
  return item.source;
};
const locateText = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};
const figureOf = doc => doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === "figure");
const childTypes = node => Array.from({ length: node.childCount }, (_, i) => node.child(i).type.name);

// Replace each needle's first text run in one transaction. Later runs go first so earlier positions stay valid.
const editDoc = (doc, edits) => {
  const state = EditorState.create({ schema, doc });
  const runs = edits.map(([needle, replacement]) => ({ ...locateText(doc, needle), replacement })).sort((a, b) => b.from - a.from);
  const transaction = runs.reduce((tr, run) => tr.insertText(run.replacement, run.from, run.to), state.tr);
  return { state, transaction, after: state.apply(transaction) };
};
const planEdits = (source, edits) => {
  const doc = docFor(source);
  const { state, transaction, after } = editDoc(doc, edits);
  return planTransaction({ before: state, after, source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
};

const tableFigure = fixtureSource("typst.figure.table");
const labelFigure = fixtureSource("typst.label.table");
const captionFigure = fixtureSource("typst.table.figure-caption-label");

test("Typst literal table figures become a table and caption container", () => {
  for (const source of [tableFigure, labelFigure, captionFigure]) {
    const doc = docFor(source);
    const figure = figureOf(doc);
    assert.ok(figure);
    assert.deepEqual(childTypes(figure), ["table", "paragraph"]);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  }
  assert.equal(figureOf(docFor(labelFigure)).attrs.label, "tab-dose");
  assert.equal(figureOf(docFor(captionFigure)).attrs.label, "tab-sample");
});

test("Typst figure cell and caption edits splice only the edited characters", () => {
  const expected = tableFigure.replace("[0.3]", "[0.7]").replace("Experiment results.", "Experiment outcomes.");
  const { after } = editDoc(docFor(tableFigure), [["0.3", "0.7"], ["results", "outcomes"]]);
  assert.equal(serialize(after.doc.toJSON(), "typst"), expected);
  const single = planEdits(captionFigure, [["Treatment", "Control"], ["group", "arm"]]);
  assert.equal(single.source, captionFigure.replace("[Treatment]", "[Control]").replace("by group.", "by arm."));
});

test("Typst figure keeps extra named arguments and the label through an edit", () => {
  const source = "#figure(\n  table(\n    columns: 2,\n    [Alpha], [Beta],\n  ),\n  placement: top,\n  caption: [Cap.],\n  kind: table,\n) <late>\n\nAfter.\n";
  const result = planEdits(source, [["Beta", "Gamma"], ["Cap.", "Cap two."]]);
  assert.equal(result.source, source.replace("[Beta]", "[Gamma]").replace("[Cap.]", "[Cap two.]"));
  assert.ok(result.source.includes("  kind: table,\n) <late>\n"));
});

test("Typst figure cell with inline math stays a table", () => {
  const source = "#figure(\n  table(\n    columns: 2,\n    [Term], [$x$],\n  ),\n  caption: [Symbols.],\n)";
  const doc = docFor(source);
  assert.deepEqual(childTypes(figureOf(doc)), ["table", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("Typst figure caption escapes a typed closing bracket", () => {
  assert.equal(escapeNativeText("]", "typst"), "\\]");
  const result = planEdits(tableFigure, [["results", "res]lts"]]);
  assert.equal(result.source, tableFigure.replace("results", `res${escapeNativeText("]", "typst")}lts`));
});

test("Typst image figure is still a figure node", () => {
  const source = "#figure(image(\"plot.png\"), caption: [A plot.]) <fig-plot>";
  const doc = docFor(source);
  assert.ok(doc.content.content.some(node => node.type.name === "figure"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("Typst figure with a top rule keeps the rule and caption on a cell edit", () => {
  const source = "#figure(\n  table(\n    columns: 2,\n    table.hline(),\n    [a], [b],\n  ),\n  caption: [Cap.],\n)";
  const doc = docFor(source);
  const figure = figureOf(doc);
  assert.deepEqual(childTypes(figure), ["table", "paragraph"]);
  assert.equal(figure.firstChild.firstChild.attrs.ruleBefore, true);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(planEdits(source, [["b", "Beta"]]).source, source.replace("[b]", "[Beta]"));
});

test("Typst figure shapes outside the table caption subset stay raw blocks", () => {
  const declined = [
    "#figure(\n  table(\n    columns: 2,\n    [a], [b],\n  ),\n)",
    "#figure(\n  table(\n    columns: 2,\n    [a], [b],\n  ),\n  [extra],\n  caption: [Cap.],\n)",
  ];
  for (const source of declined) {
    const doc = docFor(source);
    assert.ok(doc.content.content.some(node => node.type.name === "raw_block"), source);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  }
});

test("CRLF Typst figure round trips and accepts a cell edit", () => {
  const crlf = tableFigure.replace(/\n/g, "\r\n");
  const doc = docFor(crlf);
  assert.deepEqual(childTypes(figureOf(doc)), ["table", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), crlf);
  assert.equal(planEdits(crlf, [["0.3", "0.7"]]).source, crlf.replace("[0.3]", "[0.7]"));
});
