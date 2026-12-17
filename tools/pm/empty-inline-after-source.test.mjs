import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
test("Deleting the final formula after a definition reconciles blank-line ownership", () => {
  const formula = "$x loves y and y loves 5$";
  const source = 'Before stays.\n\n#let loves = math.class("relation", sym.suit.heart)\n\n' + formula + '\n\nAfter stays.\n';
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const before = EditorState.create({ schema, doc });
  const map = createPositionMap(doc, source, "typst");
  let pos;
  doc.descendants((node, at) => { if (node.type.name === "math_inline") pos = at; });
  const tr = before.tr.delete(pos, pos + 1);
  const after = before.apply(tr);
  const result = planTransaction({ before, after, source, format: "typst", map, transactions: [tr] });
  assert.equal(result.source, source.replace(formula, ""));
  assert.equal(transactionChangesContextDefinition([tr], "typst"), true);
  const committed = after.apply(applyProjectionUpdate(after.tr, schema.nodeFromJSON(parse(result.source, "typst"))));
  const nextMap = createPositionMap(committed.doc, result.source, "typst");
  const at = nextMap.toVisual(result.source.indexOf("After"), 1);
  const edit = committed.tr.insertText("Later", at, at + 5);
  const next = planTransaction({ before: committed, after: committed.apply(edit), source: result.source, format: "typst", map: nextMap, transactions: [edit] });
  assert.equal(next.source, result.source.replace("After", "Later"));
  // Undo restores exactly the original source bytes, including the equation.
  let restored = result.source;
  for (const change of [...result.changes].reverse()) restored = restored.slice(0, change.from) + change.expected + restored.slice(change.from + change.insert.length);
  assert.equal(restored, source);
});
