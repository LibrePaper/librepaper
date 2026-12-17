import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const examples = {
  makecell: String.raw`\begin{tabular}{lc}
\hline
Model & \makecell{Estimate\\(SE)} \\
\hline
OLS & \makecell[c]{0.42\\(0.05)} \\
\hline
\end{tabular}`,
  thead: String.raw`\begin{tabular}{lcc}
\hline
\thead{Model} & \thead{Estimate\\(SE)} & \thead{N} \\
\hline
OLS & 0.42 & 1200 \\
\hline
\end{tabular}`,
};

function parsed(source) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let table = null, tablePos = null;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  assert.ok(table, "LaTeX tabular is represented as an editable table");
  return { doc, table, tablePos, map: createPositionMap(doc, source, "latex") };
}

function edit(source, beforeText, afterText) {
  const context = parsed(source);
  let range = null;
  context.doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(beforeText);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
    }
  });
  assert.ok(range, `expected directly editable cell text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format: "latex",
    map: context.map,
    transactions: [tr],
  });
}

test("LaTeX makecell content and its internal line break remain directly editable", () => {
  const { table } = parsed(examples.makecell);
  const firstWrappedCell = table.child(0).child(1);
  assert.equal(firstWrappedCell.textContent, "Estimate(SE)");
  assert.equal(firstWrappedCell.child(0).child(1).type.name, "hard_break");

  const firstLine = edit(examples.makecell, "Estimate", "Effect");
  assert.equal(firstLine.source, examples.makecell.replace("Estimate", "Effect"));
  const secondLine = edit(examples.makecell, "(SE)", "(SD)");
  assert.equal(secondLine.source, examples.makecell.replace("(SE)", "(SD)"));
});

test("LaTeX thead supports both single-line and multiline editable header cells", () => {
  const { table } = parsed(examples.thead);
  assert.equal(table.child(0).child(0).textContent, "Model");
  assert.equal(table.child(0).child(1).textContent, "Estimate(SE)");
  assert.equal(table.child(0).child(1).child(0).child(1).type.name, "hard_break");

  const singleLine = edit(examples.thead, "Model", "Method");
  assert.equal(singleLine.source, examples.thead.replace("Model", "Method"));
  const afterBreak = edit(examples.thead, "(SE)", "(SD)");
  assert.equal(afterBreak.source, examples.thead.replace("(SE)", "(SD)"));
  const singleHeader = edit(examples.thead, "N", "Sample");
  assert.equal(singleHeader.source, examples.thead.replace("\\thead{N}", "\\thead{Sample}"));
});
