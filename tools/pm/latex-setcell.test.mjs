import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

test("bounded SetCell span preserves its empty placeholder in consecutive edits", () => {
  let source = String.raw`\begin{tblr}{colspec={lcc}, hline{1,Z}={0.08em}}
\SetCell[c=2]{c} Pooled sample & \\
Model & Coef. & SE \\
OLS & 0.42 & 0.05 \\
\end{tblr}`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement] of [["Pooled sample", "Full sample"], ["Coef.", "Estimate"], ["0.05", "0.06"]]) {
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
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});

for (const body of [String.raw`\SetCell[c=2]{c} Pooled & occupied \\`, String.raw`\SetCell[c=2]{c} Pooled \\`]) {
  test(`unsupported SetCell missing empty placeholder retains exact source: ${body}`, () => {
    const source = String.raw`\begin{tblr}{colspec={lc}}` + body + String.raw`\end{tblr}`;
    const doc = parse(source, "latex");
    let opaque = false;
    const walk = node => {
      if (node.type === "raw_block" && node.attrs.value.includes("SetCell")) opaque = true;
      for (const child of node.content || []) walk(child);
    };
    walk(doc);
    assert.equal(opaque, true);
    assert.equal(serialize(doc, "latex"), source);
  });
}
