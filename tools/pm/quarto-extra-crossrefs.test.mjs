import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const [id, title, body, outside] of [
  ["sol-exercise", "Solution", "Substitute the values and simplify.", "Compare with"],
  ["alg-sort", "Insertion sort", "Repeatedly insert each item into the sorted prefix.", "The method is given in"],
]) test(`Quarto ${id} body and adjacent reference prose stay editable`, () => {
  let source = `Before stays.\n\n::: {#${id}}\n\n## ${title}\n\n${body}\n\n:::\n\n${outside} @${id}.\n\nAfter stays.\n`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement] of [[title, `${title} revised`], [body, `${body} Extra detail.`], [outside, "See also"], ["After stays.", "After remains."]]) {
    const doc = schema.nodeFromJSON(parse(source, "quarto"));
    assert.equal(serialize(doc.toJSON(), "quarto"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "quarto",
      map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});
