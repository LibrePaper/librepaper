import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function tables(doc) {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "table") found.push({ node, pos }); });
  return found;
}

function editCell(source, target, replacement, expectation) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const located = tables(doc).find(({ node }) => Object.entries(expectation).every(([key, value]) => node.attrs[key] === value));
  assert.ok(located, "Expected table with parsed spacing settings");
  const map = createPositionMap(doc, source, "latex");
  const at = source.indexOf(target);
  const from = map.toVisual(at, 1), to = map.toVisual(at + target.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace(target, replacement));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "latex")).toJSON(), "latex"), result.source);
  return located.node;
}

test("Mixed native row endings retain their exact spelling after cell edits", () => {
  const source = String.raw`\begin{tabular}{ll}
Year & Yield\tabularnewline
2019 & 3.2 \\*
\end{tabular}`;
  const table = editCell(source, "Yield", "Harvest", {});
  assert.equal(table.childCount, 2);
  assert.ok(!table.textContent.includes("tabularnewline"));
});

test("Regression panel labels and estimates stay editable around booktabs spacing", () => {
  const source = String.raw`\begin{tabular}{lccc}
\toprule
& (1) & (2) & (3) \\
\midrule
\multicolumn{4}{l}{\textit{Panel A: Full sample}} \\
Treatment & 0.42 & 0.38 & 0.36 \\
\addlinespace[2pt]
\multicolumn{4}{l}{\textit{Panel B: Subsample}} \\
Controls & No & Yes & Yes \\
Fixed effects & No & No & Yes \\
\bottomrule
\end{tabular}`;
  const table = editCell(source, "Full sample", "Complete sample", {});
  assert.equal(table.childCount, 6);
  assert.ok(!table.textContent.includes("addlinespace"));
  editCell(source, "0.42", "0.43", {});
  editCell(source, "Fixed effects", "Region effects", {});
});

test("Leading stars and brackets after native row endings stay literal through a second edit", () => {
  for (const separator of [String.raw`\tabularnewline`, String.raw`\addlinespace`]) {
    for (const prefix of ["*", "["]) {
      const source = String.raw`\begin{tabular}{ll}
Year & Yield ` + (separator === String.raw`\tabularnewline` ? "" : String.raw`\\` + "\n") + separator + String.raw`
Next & Value \\
\end{tabular}`;
      const doc = schema.nodeFromJSON(parse(source, "latex"));
      const map = createPositionMap(doc, source, "latex");
      const before = EditorState.create({ schema, doc });
      const at = map.toVisual(source.indexOf("Next"), 1);
      const transaction = before.tr.insertText(prefix, at);
      const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
      assert.equal(result.reason, undefined);
      assert.equal(result.source, source.replace("Next", `{}${prefix}Next`));
      editCell(result.source, "Next", "Later", {});
    }
  }
});
