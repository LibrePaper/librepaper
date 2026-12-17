import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const declaration of [String.raw`\renewcommand{\todo}[1]{#1}`, String.raw`\def\FIXME#1{#1}`, String.raw`\let\placeholder\relax`, String.raw`\ProvideDocumentCommand{\fixme}{m}{#1}`, String.raw`\csdef{TODO}#1{#1}`]) {
  for (const type of ["raw_inline", "raw_block"]) {
    test(`${type} note override edit and removal refresh dependent notes: ${declaration}`, () => {
      const raw = schema.nodes[type].create({ value: declaration, format: "latex" });
      const content = type === "raw_inline" ? schema.nodes.paragraph.create(null, [schema.text("Before "), raw, schema.text(" after.")]) : raw;
      const doc = schema.nodes.doc.create(null, [content, schema.nodes.paragraph.create(null, schema.text("Body stays."))]);
      const state = EditorState.create({ schema, doc });
      const pos = type === "raw_inline" ? 1 + "Before ".length : 0;
      const edited = state.tr.setNodeMarkup(pos, undefined, { ...raw.attrs, value: declaration.replace(/todo|TODO|fixme|FIXME|placeholder/, "other") });
      assert.equal(transactionChangesContextDefinition([edited], "latex"), true);
      const removed = state.tr.delete(pos, pos + raw.nodeSize);
      assert.equal(transactionChangesContextDefinition([removed], "latex"), true);
      const without = state.apply(removed);
      assert.equal(transactionChangesContextDefinition([without.tr.insert(pos, raw)], "latex"), true);
    });
  }
}
test("ordinary prose edits do not trigger note override scanning or reconciliation", () => {
  const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text("Ordinary words."))]);
  const state = EditorState.create({ schema, doc });
  assert.equal(transactionChangesContextDefinition([state.tr.insertText("x", 5)], "latex"), false);
});


test("clearing a literal author note removes its wrapper and subsequent prose edits save", () => {
  let source = String.raw`Before \todo[inline]{Review} after.` + "\n\nFollowing.";
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(source, "latex")) });
  let start;
  state.doc.descendants((node, pos) => { if (node.isText && node.text === "Review") start = pos; });
  assert.equal(Number.isInteger(start), true);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, start + 6)));
  const commit = transaction => {
    const after = state.apply(transaction);
    const snapshot = schema.nodeFromJSON(parse(source, "latex"));
    const plan = planTransaction({ before: state, after, source, format: "latex", map: createPositionMap(snapshot, source, "latex"), transactions: [transaction] });
    assert.equal(plan.reason, undefined);
    source = plan.source;
    state = after;
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  };
  for (let index = 0; index < 6; index++) commit(state.tr.delete(state.selection.head - 1, state.selection.head));
  assert.equal(source, "Before  after.\n\nFollowing.");
  commit(state.tr.insertText("z"));
  assert.equal(source, "Before z after.\n\nFollowing.");
  let following;
  state.doc.descendants((node, pos) => { if (node.isText && node.text.includes("Following.")) following = pos + node.text.indexOf("Following.") + "Following".length; });
  assert.equal(Number.isInteger(following), true);
  commit(state.tr.insertText("X", following));
  assert.equal(source, "Before z after.\n\nFollowingX.");
});
