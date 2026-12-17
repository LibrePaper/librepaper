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

for (const options of ["colspec={lrr}, hline{1,Z}={0.08em}", "colspec={Q[l]Q[r]}", "colspec={lrr}, hline { 1 , Z } = { .2 pt }", "colspec={lrr}, hline{Z}={1mm}"]) {
  test(`Literal tblr cells preserve native options: ${options}`, () => {
    const three = options.includes("lrr");
    const source = "Before.\n\n" + String.raw`\begin{tblr}{` + options + "}\n" +
      String.raw`\SetRow{font=\bfseries} Region & Yield` + (three ? " & SE" : "") + String.raw` \\` + "\n" +
      "Rainfall & 3.2" + (three ? " & 0.05" : "") + String.raw` \\` + "\n" + String.raw`\end{tblr}` + "\n\nAfter.\n";
    const table = editCell(source, "Rainfall", "Temperature", {});
    assert.equal(table.childCount, 2);
    assert.ok(!table.textContent.includes("SetRow"));
    editCell(source, "Yield", "Harvest", {});
  });
}

for (const options of ["colspec={Xrr}", "colspec={lrr}, hline{2}={1pt}", "colspec={lrr}, hline{1,Z}={99em}", "colspec={lrr}, hline{1,Z}={\\width}"]) {
  test(`Unsupported tblr stays source: ${options}`, () => {
    const source = String.raw`\begin{tblr}{` + options + "}\nA & B & C \\\\\n" + String.raw`\end{tblr}`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(tables(doc).length, 0);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.ok(doc.content.content.some(node => node.type.name === "raw_block"));
  });
}
