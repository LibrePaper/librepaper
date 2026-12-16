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

test("standalone double-dollar display math owns adjacent prose and keeps its delimiters on edits", () => {
  const source = "We have\n$$\n  \\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}.\n$$\nDone.\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const math = display(doc);
  assert.equal(math.node.attrs.raw, "$$\n  \\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}.\n$$");
  assert.equal(blocksText(doc), "We haveDone.");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(edit(source, "\\frac{n(n+1)}{2}", "\\frac{n(n+1)}{3}"), source.replace("\\frac{n(n+1)}{2}", "\\frac{n(n+1)}{3}"));
});

function blocksText(doc) {
  return doc.content.content.filter(node => node.type.name === "paragraph").map(node => node.textContent.trim()).join("");
}

test("whole-line same-line double dollars are display math; adjacent single-dollar math stays inline", () => {
  const displaySource = "$$x^{y^{z}} = 1$$\n";
  const displayDoc = schema.nodeFromJSON(parse(displaySource, "latex"));
  assert.equal(display(displayDoc).node.attrs.value, "x^{y^{z}} = 1");
  assert.equal(serialize(displayDoc.toJSON(), "latex"), displaySource);

  const inlineSource = "$x$$y$ are adjacent.\n";
  const inlineDoc = schema.nodeFromJSON(parse(inlineSource, "latex"));
  const math = [];
  inlineDoc.descendants(node => { if (node.type.name === "math_inline") math.push(node); });
  assert.deepEqual(math.map(node => node.attrs.value), ["x", "y"]);
  assert.equal(serialize(inlineDoc.toJSON(), "latex"), inlineSource);
});

test("an escaped dollar inside inline math remains math content and retains its native escape", () => {
  const source = String.raw`The price is $\$5$ today.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.type.name === "math_inline") found = { node, pos }; });
  assert.ok(found);
  assert.equal(found.node.attrs.value, String.raw`\$5`);
  assert.equal(found.node.attrs.raw, String.raw`$\$5$`);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, value: String.raw`\$6` });
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace(String.raw`$\$5$`, String.raw`$\$6$`));
});

test("malformed standalone dollar displays remain protected source blocks", () => {
  for (const source of ["Before\n$$\nx + 1\nAfter\n", "Before\n$$\n\nAfter\n", "$$\n\\[a\\]\n$$", "$$\nx\n$$a$$\ny\n$$"]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    let displays = 0, rawBlocks = 0;
    doc.descendants(node => { if (node.type.name === "math_display") displays++; if (node.type.name === "raw_block") rawBlocks++; });
    assert.equal(displays, 0);
    assert.equal(rawBlocks, 1);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});
