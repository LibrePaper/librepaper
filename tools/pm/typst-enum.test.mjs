import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function enumBlock(doc) {
  let found;
  doc.descendants((node, pos) => {
    if (!found && node.type.name === "container" && node.attrs.environment === "typst-list-enum") found = { node, pos };
  });
  return found;
}

test("Typst enum.item numbers display their effective explicit values", () => {
  const source = "Before stays.\n\n#enum(\n  enum.item(1)[First step],\n  enum.item(5)[Fifth step],\n  enum.item(10)[Tenth step],\n)\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const { node } = enumBlock(doc);
  const items = Array.from({ length: node.childCount }, (_, index) => node.child(index));
  assert.deepEqual(items.map(child => child.attrs.listMarker), ["1.", "5.", "10."]);
  assert.deepEqual(items.map(child => child.textContent), ["First step", "Fifth step", "Tenth step"]);
});

test("Typst enum start option numbers editable prose and survives source edits", () => {
  const source = "Before stays.\n\n#enum(\n  start: 3,\n  [Skipping],\n  [Ahead],\n)\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const { node } = enumBlock(doc);
  assert.deepEqual(Array.from({ length: node.childCount }, (_, index) => node.child(index).attrs.listMarker), ["3.", "4."]);

  const target = source.indexOf("Ahead");
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(target, 1);
  const to = map.toVisual(target + "Ahead".length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("Coming", from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace("Ahead", "Coming"));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "typst")).toJSON(), "typst"), result.source);
});
