import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const attributes = [
  ...["column-body-outset-left", "column-body-outset-right", "column-page-left", "column-page-right",
    "column-page-inset-left", "column-page-inset-right", "column-screen-left", "column-screen-right",
    "column-screen-inset-left", "column-screen-inset-right", "r-fit-text"].map(value => `.${value}`),
  'layout-ncol=2 layout-valign="bottom"',
  'layout="[[40,-20,40], [100]]"',
  'layout-ncol=2 layout-align="left"',
];
for (const attrs of attributes) {
  test(`Quarto literal body edits preserve ${attrs}`, () => {
    const source = `Before stays.\n\n::: {${attrs}}\nFirst content.\n\nSecond content.\n:::\n\nAfter stays.\n`;
    const doc = schema.nodeFromJSON(parse(source, "quarto"));
    assert.equal(serialize(doc.toJSON(), "quarto"), source);
    let at = null;
    doc.descendants((node, pos) => {
      if (at === null && node.isText && node.text.includes("Second")) at = pos + node.text.indexOf("Second");
    });
    assert.notEqual(at, null, "literal body is editable");
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.insertText("Updated", at, at + 6);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "quarto",
      map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace("Second", "Updated"));
    assert.equal(serialize(parse(plan.source, "quarto"), "quarto"), plan.source);
    assert.equal(schema.nodeFromJSON(parse(plan.source, "quarto")).textContent, before.apply(tr).doc.textContent);
  });
}
