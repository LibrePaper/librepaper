import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const [format, body, first, second] of [
  ["latex", String.raw`\begin{tabular}{l:r}
Model & Coef. \\
\hdashline
OLS & 0.42 \\
Logit & 0.37 \\
\end{tabular}`, "Model", "Logit"],
  ["typst", "#grid(columns: 2, stroke: none, [A], [B], grid.hline(), [C], [D])", "A", "D"],
  ["typst", "#table(columns: 2, column-gutter: 8pt, row-gutter: 2pt, [A], [B], [C], [D])", "A", "D"],
  ["typst", "#table(columns: 2, [Notes], table.cell(breakable: true)[#lorem(60)])", "Notes", "After stays."],
]) test(`${format} bounded table options retain exact syntax`, () => {
  let source = `Before stays.\n\n${body}\n\nAfter stays.\n`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const needle of [first, second]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (from == null && node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const replacement = `${needle} revised`;
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format,
      map: createPositionMap(doc, source, format), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});
