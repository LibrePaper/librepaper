import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, operation) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const before = EditorState.create({ schema, doc });
  const tr = operation(before.tr, doc);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "quarto",
    map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
  assert.equal(plan.reason, undefined);
  assert.equal(serialize(parse(plan.source, "quarto"), "quarto"), plan.source);
  return plan.source;
}

test("literal funding metadata edits preserve surrounding fields", () => {
  const source = '---\nfunding: "No specific funding."\nlicense: "CC BY 4.0"\n---\n\nBody stays.\n';
  const changed = edit(source, (tr, doc) => {
    let at;
    doc.descendants((node, pos) => { if (node.isText && node.text.includes("No specific")) at = pos; });
    assert.equal(typeof at, "number");
    return tr.insertText("Some", at, at + 2);
  });
  assert.equal(changed, source.replace("No specific", "Some specific"));
});

test("Quarto OJS interpolation deletes as one exact source object", () => {
  const source = 'The count is `{ojs} n` and the native form is ${n}.\n';
  const changed = edit(source, (tr, doc) => {
    let at;
    doc.descendants((node, pos) => { if (node.type.name === "raw_inline" && node.attrs.value === '${n}') at = pos; });
    assert.equal(typeof at, "number");
    return tr.delete(at, at + 1);
  });
  assert.equal(changed, source.replace('${n}', ''));
});

for (const [format, source] of [
  ['markdown', 'The value is ${n}.\n'],
  ['quarto', 'Math $x + ${n}$ stays math.\n'],
  ['quarto', 'Code `${n}` stays code.\n'],
  ['quarto', '```js\n${n}\n```\n'],
]) test(`OJS interpolation excludes ${format}: ${source.trim()}`, () => {
  const doc = schema.nodeFromJSON(parse(source, format));
  let interpolations = 0;
  doc.descendants(node => { if (node.type.name === "raw_inline" && node.attrs.value === '${n}') interpolations++; });
  assert.equal(interpolations, 0);
  assert.equal(serialize(doc.toJSON(), format), source);
});
