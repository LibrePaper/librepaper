import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { latexDelimitedDeclarations, latexDelimitedCallAtoms } from "../../web/src/lib/prosemirror/latex-macros.js";

const declaration = String.raw`\NewDocumentCommand{\summary}{d() m}{\IfValueTF{#1}{#1: }{}#2}`;
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const call of [String.raw`\summary(Table 2){The effect is robust.}`, String.raw`\summary{No label is given here.}`]) {
  test(`literal delimited call remains one source object: ${call}`, () => {
    const source = `${declaration}\n\n${call} Following prose.`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    const native = [];
    let from = null;
    doc.descendants((node, pos) => {
      if (["raw_inline", "raw_block"].includes(node.type.name)) native.push(node.attrs.value);
      if (node.isText && node.text.includes("Following")) from = pos + node.text.indexOf("Following");
    });
    assert.equal(native.includes(declaration + "\n\n"), true);
    assert.equal(native.includes(call), true);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(Number.isInteger(from), true);
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.insertText("Later", from, from + "Following".length);
    const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex",
      map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
    assert.equal(result.reason, undefined);
    assert.equal(result.source, source.replace("Following", "Later"));
  });
}
test("unsupported signatures do not declare delimited calls", () => {
  for (const signature of ["D(){default} m", "d[] m", "d() +m", "m"]) {
    const names = latexDelimitedDeclarations(declaration.replace("d() m", signature));
    assert.equal(names.size, 0);
    assert.equal(latexDelimitedCallAtoms(String.raw`\summary(Table 2){Text}`, names).length, 0);
  }
});

import { transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

test("deleting, renaming and re-adding a literal declaration refreshes dependent calls", () => {
  const source = `${declaration}\n\nFollowing prose.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const state = EditorState.create({ schema, doc });
  let target = null;
  doc.descendants((node, pos) => {
    if (["raw_inline", "raw_block"].includes(node.type.name) && node.attrs.value === declaration + "\n\n") target = { node, pos };
  });
  assert.equal(Boolean(target), true);
  const { node, pos } = target;
  const deleted = state.tr.delete(pos, pos + node.nodeSize);
  assert.equal(transactionChangesContextDefinition([deleted], "latex"), true);
  const renamed = state.tr.setNodeMarkup(pos, null, { ...node.attrs, value: node.attrs.value.replace("summary", "overview") });
  assert.equal(transactionChangesContextDefinition([renamed], "latex"), true);
  const after = state.apply(deleted);
  const added = after.tr.insert(pos, node);
  assert.equal(transactionChangesContextDefinition([added], "latex"), true);
  const paragraph = schema.nodes.paragraph.create(null, schema.nodes.raw_inline.create({ value: declaration, format: "latex" }));
  const insertedParagraph = after.tr.insert(0, paragraph);
  assert.equal(transactionChangesContextDefinition([insertedParagraph], "latex"), true);
});
