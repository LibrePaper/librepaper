import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const object = String.raw`\resizebox{0.8\textwidth}{!}{$y = \alpha + \beta x$}`;
for (const source of [object, `Before ${object} after.`]) {
  for (const editObject of [false, true]) test(`resize math source edit ${editObject}: ${source}`, () => {
    if (source === object && !editObject) {
      const short = String.raw`\resizebox{0.5\linewidth}{!}{$x^2$}`;
      assert.equal(parse(short, "latex").content[0].content[0].attrs.value, short);
    }
    const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const before = EditorState.create({ schema, doc });
    let tr;
    if (editObject) {
      doc.descendants((node, pos) => {
        if (node.type.name === "raw_inline" && node.attrs.value === object) {
          tr = before.tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: object.replace("beta", "gamma") });
        }
      });
    } else {
      doc.descendants((node, pos) => {
        if (node.isText && node.text.includes("Before")) tr = before.tr.insertText("Changed", pos, pos + 6);
      });
      if (source === object) return;
    }
    assert.equal(Boolean(tr), true);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
      map: createPositionMap(doc, source, "latex"), transactions: [tr] });
    assert.equal(plan.source, editObject ? source.replace("beta", "gamma") : source.replace("Before", "Changed"));
  });
}
