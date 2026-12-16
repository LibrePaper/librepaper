import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function blockShape(doc) {
  return Array.from({ length: doc.childCount }, (_, index) => {
    const block = doc.child(index);
    return [block.type.name, block.textContent];
  });
}

function deleteDisplay(source, format) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let display = null;
  doc.descendants((node, pos) => {
    if (!display && node.type.name === "math_display") display = { node, pos };
  });
  assert.ok(display, `${format} display object parsed`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.delete(display.pos, display.pos + display.node.nodeSize);
  const after = before.apply(transaction);
  const result = planTransaction({ before, after, source, format,
    map: createPositionMap(doc, source, format), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.deepEqual(blockShape(schema.nodeFromJSON(parse(result.source, format))), blockShape(after.doc));
  return result.source;
}

test("deleting bracket display math retains the paragraph seam on reparse", () => {
  const source = "Before stays.\n\nThe integral is\n\\[\nx + 1\n\\]\nas shown.\n\nAfter stays.\n";
  assert.equal(deleteDisplay(source, "latex"), "Before stays.\n\nThe integral is\n\nas shown.\n\nAfter stays.\n");
});

test("deleting Typst display math retains the paragraph seam on reparse", () => {
  const source = "Before stays.\n\nThe integral is\n$ x + 1 $\nas shown.\n\nAfter stays.\n";
  assert.equal(deleteDisplay(source, "typst"), "Before stays.\n\nThe integral is\n\nas shown.\n\nAfter stays.\n");
});
