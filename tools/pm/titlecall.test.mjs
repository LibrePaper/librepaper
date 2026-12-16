import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = fixtures.find(item => item.id === "typst.title.block-align");
const CALL = "#title()";
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const titleAtoms = doc => {
  const found = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_inline" && node.attrs.value === CALL) found.push({ node, pos });
  });
  return found;
};
const planEdit = (source, doc, build) => {
  const before = EditorState.create({ schema, doc });
  const transaction = build(before.tr);
  const result = planTransaction({
    before, after: before.apply(transaction), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  });
  assert.equal(typeof result.reason, "undefined", `planner rejected the edit: ${result.reason}`);
  return result.source;
};

test("the aligned title block round trips with one #title() atom at its exact source range", () => {
  const source = fixture.source;
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const atoms = titleAtoms(doc);
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0].node.marks[0].type.name, "text_style");
  const at = fixture.objects.find(item => item.text === CALL).at;
  assert.equal(source.indexOf(CALL), at);
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(atoms[0].pos, -1), at);
  assert.equal(map.toSource(atoms[0].pos + 1, 1), at + CALL.length);
});

test("editing the title atom value splices exactly", () => {
  const source = fixture.source;
  const doc = docFor(source);
  const [{ node, pos }] = titleAtoms(doc);
  const result = planEdit(source, doc, tr => tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: "#title(level: 1)" }));
  assert.equal(result, source.replace(CALL, "#title(level: 1)"));
});

test("deleting the title atom removes exactly its source and keeps the wrapper", () => {
  // Known limit: the empty #text(...)[] reparses as a raw atom, so the live document and a
  // fresh parse differ until the editor reparses. The exact source below is what is asserted.
  const source = fixture.source;
  const doc = docFor(source);
  const [{ pos }] = titleAtoms(doc);
  const result = planEdit(source, doc, tr => tr.delete(pos, pos + 1));
  assert.equal(result, source.replace(CALL, ""));
});

test("typing in the other prose of the title block splices exactly", () => {
  const source = fixture.source;
  const doc = docFor(source);
  let at = null;
  doc.descendants((node, pos) => {
    if (at == null && node.isText && node.text.includes("Ada")) at = pos + node.text.indexOf("Ada") + 1;
  });
  assert.ok(at != null);
  const result = planEdit(source, doc, tr => tr.insertText("x", at));
  assert.equal(result, source.replace("Ada Example", "Axda Example"));
});

test("a bare #title() in an align body keeps one atom with its exact range", () => {
  const source = "#align(center)[\n  #title()\n]";
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const atoms = titleAtoms(doc);
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0].node.marks.length, 0);
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(atoms[0].pos, -1), source.indexOf(CALL));
  assert.equal(map.toSource(atoms[0].pos + 1, 1), source.indexOf(CALL) + CALL.length);
});

test("text before and after the title atom share one style wrapper", () => {
  const source = "#align(center)[\n  #text(size: 18pt)[Before #title() after]\n]";
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const atoms = titleAtoms(doc);
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0].node.marks[0].type.name, "text_style");
  const styledText = [];
  doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === "text_style")) styledText.push(node.text); });
  assert.deepEqual(styledText, ["Before ", " after"]);
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(atoms[0].pos, -1), source.indexOf(CALL));
  assert.equal(map.toSource(atoms[0].pos + 1, 1), source.indexOf(CALL) + CALL.length);
});

// Inline marks of the paragraph, with adjacent runs of equal marks merged, so an edited document
// and a fresh parse of its source compare equal even when text nodes are split differently.
const inlineMarks = doc => {
  const runs = [];
  doc.descendants(node => {
    if (!node.isInline) return;
    const text = node.isText ? node.text : node.attrs.value;
    const marks = node.marks.map(mark => mark.type.name).join(",");
    const last = runs.at(-1);
    if (last && last.marks === marks && node.isText && last.node.isText) last.text += text;
    else runs.push({ text, marks, node });
  });
  return runs.map(({ text, marks }) => [text, marks]);
};
const boxedSource = "A #text(fill: red)[#title()] B";

test("typing unmarked text directly before a styled atom stays outside its wrapper", () => {
  const doc = docFor(boxedSource);
  const [{ pos }] = titleAtoms(doc);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("x", pos);
  const result = planTransaction({
    before, after: before.apply(transaction), source: boxedSource, format: "typst",
    map: createPositionMap(doc, boxedSource, "typst"), transactions: [transaction],
  });
  assert.equal(result.source, "A x#text(fill: red)[#title()] B");
  assert.deepEqual(inlineMarks(docFor(result.source)), inlineMarks(before.apply(transaction).doc));
});

test("typing unmarked text directly after a styled atom stays outside its wrapper", () => {
  const doc = docFor(boxedSource);
  const [{ pos }] = titleAtoms(doc);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.setStoredMarks([]).insertText("x", pos + 1);
  const result = planTransaction({
    before, after: before.apply(transaction), source: boxedSource, format: "typst",
    map: createPositionMap(doc, boxedSource, "typst"), transactions: [transaction],
  });
  assert.equal(result.source, "A #text(fill: red)[#title()]x B");
  assert.deepEqual(inlineMarks(docFor(result.source)), inlineMarks(before.apply(transaction).doc));
});

test("typing text with the wrapper's mark directly after a styled atom stays inside its wrapper", () => {
  const doc = docFor(boxedSource);
  const [{ pos }] = titleAtoms(doc);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("y", pos + 1);
  const result = planTransaction({
    before, after: before.apply(transaction), source: boxedSource, format: "typst",
    map: createPositionMap(doc, boxedSource, "typst"), transactions: [transaction],
  });
  assert.equal(result.source, "A #text(fill: red)[#title()y] B");
  assert.deepEqual(inlineMarks(docFor(result.source)), inlineMarks(before.apply(transaction).doc));
});

test("two adjacent title atoms in one wrapper each keep their exact range", () => {
  const source = "#text(fill: red)[#title() #title(level: 1)]";
  const doc = docFor(source);
  const atoms = titleAtoms(doc);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(atoms.length, 1);
  const second = [];
  doc.descendants((node, pos) => { if (node.type.name === "raw_inline" && node.attrs.value === "#title(level: 1)") second.push(pos); });
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(atoms[0].pos, -1), source.indexOf(CALL));
  assert.equal(map.toSource(atoms[0].pos + 1, 1), source.indexOf(CALL) + CALL.length);
  assert.equal(map.toSource(second[0], -1), source.indexOf("#title(level: 1)"));
  assert.equal(map.toSource(second[0] + 1, 1), source.indexOf("#title(level: 1)") + "#title(level: 1)".length);
});

test("the title block round trips with CRLF line endings", () => {
  const source = fixture.source.replace(/\n/g, "\r\n");
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const [{ pos }] = titleAtoms(doc);
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(pos, -1), source.indexOf(CALL));
});
