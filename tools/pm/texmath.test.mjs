import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { structuralChanges } from "../../web/src/lib/prosemirror/structure.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const bracket = String.raw`\documentclass{article}
\begin{document}

Before stays.

The integral is
\[
  \int_0^1 x^2 \, dx = \frac{1}{3}.
\]
as shown.

After stays.

\end{document}
`;
const matrix = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}

Before stays.

\[
  A = \begin{pmatrix}
    1 & 0 \\
    0 & 1
  \end{pmatrix}
\]

After stays.

\end{document}
`;

function display(doc) {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.type.name === "math_display") found = { node, pos }; });
  assert.ok(found, "expected display math object");
  return found;
}

function edit(source, fromValue, toValue) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const math = display(doc);
  assert.ok(math.node.attrs.value.includes(fromValue));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.setNodeMarkup(math.pos, undefined, {
    ...math.node.attrs,
    value: math.node.attrs.value.replace(fromValue, toValue),
  });
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("bracket display math is a protected object between live prose", () => {
  const doc = schema.nodeFromJSON(parse(bracket, "latex"));
  const math = display(doc);
  assert.equal(math.node.attrs.value, String.raw`\int_0^1 x^2 \, dx = \frac{1}{3}.`);
  assert.equal(serialize(doc.toJSON(), "latex"), bracket);
  assert.equal(edit(bracket, String.raw`\frac{1}{3}`, String.raw`\frac{1}{4}`), bracket.replace(String.raw`\frac{1}{3}`, String.raw`\frac{1}{4}`));
});

test("pmatrix remains inside one editable display object with exact native delimiters", () => {
  const doc = schema.nodeFromJSON(parse(matrix, "latex"));
  const math = display(doc);
  assert.ok(math.node.attrs.value.includes(String.raw`\begin{pmatrix}`));
  assert.ok(math.node.attrs.value.includes(String.raw`\end{pmatrix}`));
  assert.equal(serialize(doc.toJSON(), "latex"), matrix);
  assert.equal(edit(matrix, "1 & 0", "2 & 0"), matrix.replace("1 & 0", "2 & 0"));
});

test("deleting bracket display math preserves neighboring paragraph separation", () => {
  const source = String.raw`Before stays.

\[
  x + 1
\]

After stays.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const math = display(doc);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.delete(math.pos, math.pos + math.node.nodeSize);
  const changes = structuralChanges({ before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.ok(Array.isArray(changes));
  let result = source;
  for (const change of [...changes].reverse()) result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  assert.equal(result, "Before stays.\n\nAfter stays.");
});
