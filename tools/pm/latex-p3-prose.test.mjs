import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const cases = [
  [String.raw`\begin{mdframed}[linecolor=black]
A framed paragraph of text.
\end{mdframed}`, 'framed paragraph'],
  [String.raw`\begin{fullwidth}
  A wide table or figure can go here.
\end{fullwidth}`, 'wide'],
  [String.raw`\IEEEPARstart{W}{e} study the bias of field estimators.`, 'e'],
  [String.raw`\uppercase{Sample} and \lowercase{NOTE}`, 'Sample'],
  [String.raw`\uppercase{Sample} and \lowercase{NOTE}`, 'NOTE'],
];
for (const [body, word] of cases) test(`native P3 prose edit: ${word}`, () => {
  const source = `Before stays.\n\n${body}\n\nAfter stays.\n`;
  const doc = schema.nodeFromJSON(parse(source, 'latex'));
  assert.equal(serialize(doc.toJSON(), 'latex'), source);
  let range;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = word === 'e' ? (node.text === 'e' ? 0 : -1) : node.text.indexOf(word);
    if (at >= 0) range = { from: pos + at, to: pos + at + word.length };
  });
  assert.ok(range, 'native prose is directly editable');
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText('Updated', range.from, range.to);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: 'latex',
    map: createPositionMap(doc, source, 'latex'), transactions: [tr] });
  assert.equal(plan.reason, undefined);
  const expected = source.replace(body, body.replace(word, 'Updated'));
  assert.equal(plan.source, expected);
  assert.equal(serialize(parse(expected, 'latex'), 'latex'), expected);
});
