import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, target, replacement, expectedMark) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  let mark;
  doc.descendants(node => {
    if (node.isText && node.text.includes(target)) mark = node.marks.find(item => item.type.name === expectedMark);
  });
  assert.ok(mark, `Expected ${expectedMark} mark on ${target}`);
  const at = source.indexOf(target);
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(at, 1), to = map.toVisual(at + target.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace(target, replacement));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "typst")).toJSON(), "typst"), result.source);
}

test("Typst strong delta keeps its exact arguments while prose remains editable", () => {
  edit("Before stays.\n\n#strong(delta: 300)[Heavier than usual] and #strong(delta: -100)[lighter]\n\nAfter stays.\n", "Heavier than usual", "Stronger than usual", "typst_strong_delta");
  const doc = schema.nodeFromJSON(parse("#strong(delta: -100)[lighter]", "typst"));
  let delta;
  doc.descendants(node => { if (node.isText) delta = node.marks.find(mark => mark.type.name === "typst_strong_delta")?.attrs.delta; });
  assert.equal(delta, -100);
});

test("Typst overline, upper and lower calls keep content editable with source wrappers", () => {
  edit("Before stays.\n\n#overline[Overlined words] in a line.\n\nAfter stays.\n", "Overlined words", "Marked words", "overline");
  edit("Before stays.\n\n#upper[shouting text] in a line.\n\nAfter stays.\n", "shouting text", "bold text", "typst_upper");
  edit("Before stays.\n\n#lower[QUIET TEXT] in a line.\n\nAfter stays.\n", "QUIET TEXT", "CALM TEXT", "typst_lower");
});
