import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) range = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(range, `editable Typst prose exists: ${needle}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const planned = planTransaction({ before, after: before.apply(tr), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [tr] });
  assert.equal(planned.reason, undefined);
  const expected = source.replace(needle, replacement);
  assert.equal(planned.source, expected);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, "typst")).toJSON(), "typst"), expected);
  return planned.source;
}

function editRoundTrip(source, needle, replacement) {
  const expected = source.replace(needle, replacement);
  assert.equal(edit(source, needle, replacement), expected);
  assert.equal(edit(expected, replacement, needle), source, "the reverse prose edit restores exact native bytes");
  return expected;
}

test("literal Typst rectangle content stays editable around native inset and outset options", () => {
  const source = "#rect(inset: 10pt, outset: 2pt, stroke: 0.5pt)[Padded text]\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(doc.child(0).type.name, "container");
  assert.equal(doc.child(0).attrs.environment, "typst-geometry-rect");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  editRoundTrip(source, "Padded text", "Comfortably padded");
});

test("page and pad wrapper edits preserve indentation, options, and line endings", () => {
  const page = "#page(margin: 3cm)[\n  A page with wider margins than the rest of the document.\n]\n";
  editRoundTrip(page, "wider margins", "broader margins");

  const pad = "#pad(x: 1em, y: 0.5em)[\r\n  Padded on both sides.\r\n]\r\n";
  editRoundTrip(pad, "both sides", "either side");
});

test("square and circle prose survives hard breaks and a hidden local set rule", () => {
  const square = "#square[\n  Automatically \\\n  sized to fit.\n]\n";
  editRoundTrip(square, "Automatically", "Conveniently");

  const circle = "#circle[\n  #set align(center + horizon)\n  Automatically \\\n  sized to fit.\n]\n";
  const doc = schema.nodeFromJSON(parse(circle, "typst"));
  assert.equal(doc.child(0).type.name, "container");
  assert.equal(doc.child(0).attrs.environment, "typst-geometry-circle");
  assert(!doc.child(0).textContent.includes("set align"));
  editRoundTrip(circle, "Automatically", "Predictably");
});

test("inline Typst rotate with reflow keeps its arguments and surrounding text", () => {
  const source = "Hello #rotate(90deg, reflow: true)[World]!\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let rotated = false;
  doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === "typst_rotate")) rotated = true; });
  assert(rotated, "the rotate body is an editable styled text run");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  editRoundTrip(source, "World", "reader");
});
