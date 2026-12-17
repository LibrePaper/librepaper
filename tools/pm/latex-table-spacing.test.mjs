import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { tableNodeSpecs } from "../../web/src/lib/prosemirror/tables.js";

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

test("Grouped arraystretch table spacing stays exact while cells remain editable", () => {
  const source = "Before.\n\n{\\renewcommand{\\arraystretch}{1.4}\n\\begin{tabular}{lr}\n\\hline\nModel & N \\\\\n\\hline\nOLS & 1200 \\\\\n\\hline\n\\end{tabular}}\n\nAfter.\n";
  const table = editCell(source, "1200", "1250", { latexArrayStretch: "1.4" });
  const dom = tableNodeSpecs.table.toDOM(table);
  assert.match(dom[1].style, /--pm-array-stretch:1\.4/);
});

test("Grouped tabcolsep survives cell edits inside a table float", () => {
  const source = "Before.\n\n\\begin{table}[htbp]\n\\centering\n\\caption{Estimates}\n{\\setlength{\\tabcolsep}{2pt}\n\\begin{tabular}{lcr}\n\\hline\nModel & Coef. & SE \\\\\n\\hline\nOLS & 0.42 & 0.05 \\\\\n\\hline\n\\end{tabular}}\n\\end{table}\n\nAfter.\n";
  const table = editCell(source, "0.42", "0.43", { latexTabColSep: "2pt" });
  const dom = tableNodeSpecs.table.toDOM(table);
  assert.match(dom[1].style, /--pm-tab-col-sep:2pt/);
});

test("LaTeX table spacing styles flow to actual table cell padding", () => {
  const css = readFileSync(new URL("../../web/src/lib/prosemirror/tables.css", import.meta.url), "utf8");
  assert.match(css, /calc\(\.4rem \* var\(--pm-array-stretch, 1\)\)/);
  assert.match(css, /var\(--pm-tab-col-sep, \.55rem\)/);
});
