import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = String.raw`\documentclass{article}
\begin{document}

Before stays.

\begin{tabular}{lcr}
\hline
Model & Estimate & $N$ \\
\hline
OLS & 0.42 & 1200 \\
Logit & 0.37 & 1200 \\
\hline
\end{tabular}

After stays.

\end{document}
`;

function setup() {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const before = EditorState.create({ schema, doc });
  const map = createPositionMap(doc, source, "latex");
  let atom = null;
  doc.descendants((node, pos) => {
    if (!atom && node.type.name === "math_inline" && node.attrs.value === "N") atom = { node, pos };
  });
  assert.ok(atom, "tabular cell contains the math atom");
  return { doc, before, map, atom };
}

test("tabular cell math atom maps to its exact native source for deletion", () => {
  const { before, map, atom } = setup();
  const transaction = before.tr.delete(atom.pos, atom.pos + atom.node.nodeSize);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace("$N$", ""));
});

test("tabular cell math source replacement edits only the atom spelling", () => {
  const { before, map, atom } = setup();
  const transaction = before.tr.setNodeMarkup(atom.pos, undefined, { ...atom.node.attrs, value: "N + 1" });
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace("$N$", "$N + 1$"));
});

test("invalid cell after deleting the last marked span falls back to the whole original table", () => {
  const markedSource = String.raw`\documentclass{article}
\begin{document}

\begin{tabular}{ll}
\textbf{A} & B \\
\end{tabular}

\end{document}
`;
  const doc = schema.nodeFromJSON(parse(markedSource, "latex"));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr;
  let marked = null;
  doc.descendants((node, pos) => {
    if (!marked && node.isText && node.marks.some(mark => mark.type.name === "strong")) marked = { pos, size: node.nodeSize };
  });
  assert.ok(marked, "the cell contains a marked span");
  transaction.delete(marked.pos, marked.pos + marked.size);
  let invalidCell = null;
  transaction.doc.descendants((node, pos) => {
    if (!invalidCell && node.type.name === "table_cell" && node.attrs.raw?.includes("B")) invalidCell = { node, pos };
  });
  assert.ok(invalidCell, "the second cell is present");
  transaction.setNodeMarkup(invalidCell.pos, undefined, { ...invalidCell.node.attrs, raw: null });
  assert.equal(serialize(transaction.doc.toJSON(), "latex"), markedSource);
});
