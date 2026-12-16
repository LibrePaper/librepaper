import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { structuralChanges } from "../../web/src/lib/prosemirror/structure.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const findNode = (doc, type) => {
  let result = null;
  doc.descendants((node, pos) => {
    if (!result && node.type.name === type) result = { node, pos };
  });
  return result;
};
const remove = (source, format, type, expected) => {
  const before = EditorState.create({ schema, doc: docFor(source, format) });
  const found = findNode(before.doc, type);
  assert.ok(found, `parsed ${type}`);
  const tr = before.tr.delete(found.pos, found.pos + found.node.nodeSize);
  const after = before.apply(tr);
  const changes = structuralChanges({ before, after, source, format, map: createPositionMap(before.doc, source, format), transactions: [tr] });
  assert.ok(Array.isArray(changes), `planned ${type} deletion`);
  let result = source;
  for (const change of [...changes].reverse()) {
    assert.equal(result.slice(change.from, change.to), change.expected);
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  assert.equal(result, expected);
};

test("deleting an inline math atom removes only its exact native source", () => {
  remove("Before $x + 1$ after.", "markdown", "math_inline", "Before  after.");
});

test("deleting a block math atom keeps one native separator between neighbors", () => {
  const source = "Before.\n\n\\begin{equation}\nx + 1\n\\end{equation}\n\nAfter.";
  remove(source, "latex", "math_display", "Before.\n\nAfter.");
});

test("deleting a raw block preserves the original paragraph seam", () => {
  const source = "Before.\n\n\\begin{verbatim}\nraw material\n\\end{verbatim}\n\nAfter.";
  remove(source, "latex", "raw_block", "Before.\n\nAfter.");
});

test("deleting a block object at the end retains its terminal newline", () => {
  const source = "Before.\n\n\\begin{verbatim}\nraw material\n\\end{verbatim}";
  remove(source, "latex", "raw_block", "Before.\n");
});

test("object deletion declines a selection that also removes prose", () => {
  const source = "Before $x$ after.";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const object = findNode(before.doc, "math_inline");
  const tr = before.tr.delete(object.pos - 1, object.pos + object.node.nodeSize);
  const after = before.apply(tr);
  const changes = structuralChanges({ before, after, source, format: "markdown", map: createPositionMap(before.doc, source, "markdown"), transactions: [tr] });
  assert.equal(changes, null);
});

test("object deletion declines a source range that crosses a protected comment", () => {
  const source = "Before.\n\n\\[\n% protected\nx + 1\n\\]\n\nAfter.";
  const before = EditorState.create({ schema, doc: docFor(source, "latex") });
  const object = findNode(before.doc, "math_display");
  const tr = before.tr.delete(object.pos, object.pos + object.node.nodeSize);
  const after = before.apply(tr);
  const map = createPositionMap(before.doc, source, "latex");
  const changes = structuralChanges({ before, after, source, format: "latex", map, transactions: [tr] });
  assert.equal(changes, null);
});
