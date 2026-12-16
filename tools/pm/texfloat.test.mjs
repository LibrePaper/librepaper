import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function findText(doc, needle) {
  let found;
  doc.descendants((node, position) => {
    if (!found && node.isText) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) found = { from: position + offset, to: position + offset + needle.length, marks: doc.resolve(position + offset + 1).marks() };
    }
  });
  assert.ok(found, `editable text exists: ${needle}`);
  return found;
}

function changeText(doc, needle, replacement) {
  const range = findText(doc, needle);
  return new Transform(doc).replaceWith(range.from, range.to, schema.text(replacement, range.marks)).doc;
}

const cases = [
  [String.raw`\documentclass{article}
\begin{document}

Before stays.

\begin{table}
\caption{Summary statistics}\label{tab:stats}
\begin{tabular}{lr}
Mean & 3.2 \\
\end{tabular}
\end{table}

After stays.

\end{document}
`, "Summary statistics", "Mean", "tab:stats"],
  [String.raw`\documentclass{article}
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
`, "Regression", "Income", "tab:turnout"],
];

test("captioned LaTeX table floats expose caption prose and table cells, hiding label and layout commands", () => {
  for (const [source, captionWord, cellWord, label] of cases) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const containers = [], tables = [], text = [];
    doc.descendants((node, position) => {
      if (node.type.name === "container" && /^table\*?$/.test(node.attrs.environment)) containers.push(node);
      if (node.type.name === "table") tables.push(node);
      if (node.isText) text.push(node.text);
    });
    assert.equal(containers.length, 1);
    assert.equal(tables.length, 1);
    assert(text.join(" ").includes(captionWord));
    assert(text.join(" ").includes(cellWord));
    assert(!text.join(" ").includes(label), "label command and key remain hidden from Visual text");
    assert(!text.includes("\\centering"), "centering remains hidden native syntax");
  }
});

test("caption and cell edits preserve labels, booktabs rules, wrappers, and exact gaps", () => {
  const [source] = cases[1];
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const captionEdit = changeText(doc, "Regression", "Turnout");
  const expectedCaption = source.replace("Regression estimates", "Turnout estimates");
  assert.equal(serialize(captionEdit.toJSON(), "latex"), expectedCaption);

  const cellEdit = changeText(captionEdit, "Income", "Household income");
  const expected = expectedCaption.replace("Income & 0.12", "Household income & 0.12");
  assert.equal(serialize(cellEdit.toJSON(), "latex"), expected);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, "latex")).toJSON(), "latex"), expected);
  for (const token of ["\\label{tab:turnout}", "\\centering", "\\toprule", "\\midrule", "\\bottomrule", "\\end{table}"]) assert(expected.includes(token));
});

test("caption and grid text map to their exact source offsets", () => {
  const [source] = cases[1];
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const map = createPositionMap(doc, source, "latex");
  const captionPos = findText(doc, "Regression").from;
  const captionOffset = source.indexOf("Regression");
  assert.equal(map.toSource(captionPos), captionOffset);
  assert.equal(map.toVisual(captionOffset), captionPos);
  const cellPos = findText(doc, "Income").from;
  const cellOffset = source.indexOf("Income &");
  assert.equal(map.toSource(cellPos), cellOffset);
  assert.equal(map.toVisual(cellOffset), cellPos);
});
