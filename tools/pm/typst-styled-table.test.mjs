import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const captionFirst of [true, false]) test(`styled table literal edits, caption first=${captionFirst}`, () => {
  const table = `table(
    // Keep this styling note private.
    columns: (6em, auto),
    align: (left, right),
    inset: (x: 8pt, y: 4pt),
    stroke: (x, y) => if y <= 1 { (top: 0.5pt) },
    fill: (x, y) => if y > 0 and calc.rem(y, 2) == 0 { rgb("#abcdef") },
    table.header[Region][Count],
    [North], [57.9],
    [South], [108.2],
  )`;
  const caption = "caption: [Measured districts]";
  let source = `Before stays.\n\n#figure(\n  ${captionFirst ? caption + ',\n  placement: top,\n  ' + table : table + ',\n  placement: top,\n  ' + caption},\n) <tab:districts>\n\nAfter stays.\n`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement] of [["Measured districts", "Surveyed districts"], ["Region", "Area"], ["North", "East"], ["108.2", "109.3"], ["After stays.", "After remains."]]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
      if (node.isText) assert.equal(node.text.includes("styling note"), false);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "typst",
      map: createPositionMap(doc, source, "typst"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});

import { literalTypstRowStyle } from "../../web/src/lib/prosemirror/typst-table-style.js";
for (const style of [
  'stroke: (column, row) => if row >= 3 { (bottom: 2mm + red) }',
  'stroke: (i, j) => if j == 0 { (left: .5pt) }',
  'fill: (column, row) => if row > 2 and calc.rem(row, 3) == 1 { rgb("#a0b1c2") }',
  'fill: (a, b) => if calc.rem(b, 2) == 0 { gray }',
  'fill: (a, b) => if b != 7 { luma(230) }',
]) test(`bounded literal row style: ${style}`, () => assert.equal(literalTypstRowStyle(style), true));
for (const style of [
  'fill: (a, b) => if b > 0 { calculate() }',
  'fill: (a, b) => if a > 0 { red }',
  'fill: (a, b) => if b > 0 or b < 2 { red }',
  'fill: (a, b) => if calc.rem(b, 0) == 0 { red }',
  'fill: (a, b) => if calc.rem(b, 2) == 2 { red }',
  'fill: (a, b) => if b > 0 { red } else { blue }',
  'stroke: (a, b) => if b > 0 { (bottom: width) }',
]) test(`unsupported style logic stays protected: ${style}`, () => assert.equal(literalTypstRowStyle(style), false));
