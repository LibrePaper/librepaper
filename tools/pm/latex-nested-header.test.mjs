import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

test("literal nested header preserves inner row breaks through consecutive edits", () => {
  let source = String.raw`Before stays.

\begin{tabular}{lc}
\hline
Group & \begin{tabular}{@{}c@{}}Mean \\ (SD) \end{tabular} \\
\hline
Men & 4.2 \\
Women & 3.9 \\
\hline
\end{tabular}

After stays.`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement, native = replacement] of [["Mean", "Average"], ["Average", "Rate % # &", String.raw`Rate \% \# \&`], ["4.2", "4.5"], ["(SD)", ""], ["Before", "Earlier"], ["3.9", "3.8"]]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
      map: createPositionMap(doc, source, "latex"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, native));
    source = plan.source;
  }
});


test("preexisting escaped literal header text remains editable", () => {
  const source = String.raw`\begin{tabular}{lc}Group & \begin{tabular}{@{}c@{}}Rate \% \\ (SD) \end{tabular} \\ Men & 4.2 \\ \end{tabular}`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const before = EditorState.create({ schema, doc });
  let from;
  doc.descendants((node, pos) => {
    if (node.isText && node.text.includes("Rate")) from = pos + node.text.indexOf("Rate");
  });
  assert.equal(typeof from, "number");
  const tr = before.tr.insertText("Share", from, from + 4);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.source, source.replace("Rate", "Share"));
});
