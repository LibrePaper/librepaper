import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function parseDoc(source) {
  return schema.nodeFromJSON(parse(source, "latex"));
}

function findText(doc, needle) {
  let found;
  doc.descendants((node, position) => {
    if (found || !node.isText) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) found = { from: position + offset, marks: doc.resolve(position + offset + 1).marks() };
  });
  assert.ok(found, `editable text exists: ${needle}`);
  return found;
}

test("basic LaTeX tabular cells and math map through the full document parser", () => {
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
  const doc = parseDoc(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const tables = [], math = [];
  doc.descendants((node, position) => {
    if (node.type.name === "table") tables.push({ node, position });
    if (node.type.name === "math_inline") math.push({ node, position });
  });
  assert.equal(tables.length, 1);
  assert.equal(tables[0].node.childCount, 3);
  assert.equal(math.length, 1, "$N$ is a normal selectable math atom inside its cell");

  const map = createPositionMap(doc, source, "latex");
  const nativeMath = source.indexOf("$N$");
  assert.equal(map.toVisual(nativeMath), math[0].position);
  assert.equal(map.toSource(math[0].position), nativeMath);

  const target = findText(doc, "Estimate");
  const tr = new Transform(doc).insert(target.from + "Estimate".length, schema.text("d", target.marks));
  const changed = serialize(tr.doc.toJSON(), "latex");
  assert.equal(changed, source.replace("Estimate", "Estimated"));
  assert.equal(serialize(parse(changed, "latex"), "latex"), changed);
});

test("captioned LaTeX table floats retain one exact native source owner", () => {
  const source = String.raw`\documentclass{article}
\usepackage{booktabs}
\begin{document}

Before stays.

\begin{table}[htbp]
  \centering
  \caption{Regression estimates for turnout.}
  \label{tab:turnout}
  \begin{tabular}{lcc}
    \toprule
    Variable & Coef. & SE \\
    \midrule
    Age & 0.03 & 0.01 \\
    Income & 0.12 & 0.04 \\
    \bottomrule
  \end{tabular}
\end{table}

After stays.

\end{document}
`;
  const doc = parseDoc(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const float = source.slice(source.indexOf("\\begin{table}"), source.indexOf("\\end{table}") + "\\end{table}".length);
  let preservedOwner = false, nestedTable = false;
  doc.descendants(node => {
    if (node.attrs.raw?.trim() === float || node.attrs.value?.trim() === float) preservedOwner = true;
    if (node.type.name === "table") nestedTable = true;
  });
  assert.equal(nestedTable, false, "the captioned float is not misrepresented as a bare tabular grid");
  assert(preservedOwner, "the full caption, label, rules, and tabular source stay under one exact block owner");
});
