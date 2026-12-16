import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { EditorState } from "prosemirror-state";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("inline Typst content scope keeps exact delimiters around editable text", () => {
  const source = "Hello #[, world] again.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  let target = null;
  doc.descendants((node, pos) => {
    if (node.isText && node.text.includes("world")) target = { from: pos + node.text.indexOf("world"), to: pos + node.text.indexOf("world") + 5 };
  });
  assert.ok(target);
  const map = createPositionMap(doc, source, "typst");
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("everyone", target.from, target.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "typst", map, transactions: [tr] });
  assert.equal(result.source, "Hello #[, everyone] again.\n");
});
