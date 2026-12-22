import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
const tables = blocks => blocks.flatMap(block => [...(block.kind === "table" ? [block] : []), ...tables(block.children || [])]);
function edit(source, word, text) {
  const parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.text === word);
  assert.ok(field, `missing literal span body ${word}`);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: word.length, text });
  assert.ok(plan);
  assert.equal(plan.source, source.replace(word, text));
  return plan.source;
}
for (const name of ["tabular", "longtable"]) for (const nl of ["\n", "\r\n"]) test(`${name}: full fixed-column row exposes only literal body (${nl.length})`, () => {
  const source = [`\\begin{${name}}{lll}`, String.raw`A & B & C \\`, "\\midrule", String.raw`\multicolumn{3}{r}{{Continued on next page}} \\`, "\\endfoot", String.raw`X & Y & Z \\`, `\\end{${name}}`, "", "Following."].join(nl);
  const parsed = parseDocument(source, "latex"), table = tables(parsed.blocks)[0];
  assert.ok(table);
  assert.equal(table.children[1].children.length, 1);
  assert.equal(table.children[1].children[0].colspan, 3);
  assert.equal(parsed.fields.some(field => field.text.includes("multicolumn")), false);
  let edited = edit(source, "Continued on next page", "More on next page");
  edited = edit(edited, "More on next page", "Keep reading");
  edit(edited, "Following.", "Afterwards.");
});
test("partial-row spans require the complete fixed-column total", () => {
  const source = String.raw`\begin{tabular}{|l|c|r|}
\multicolumn{2}{|c|}{Pooled sample} & Count \\
A & B & C \\
\end{tabular}`;
  const table = tables(parseDocument(source, "latex").blocks)[0];
  assert.equal(table.children[0].children[0].colspan, 2);
  assert.equal(table.children[0].children.length, 2);
  edit(source, "Pooled sample", "Combined sample");
});
test("empty span body can refill without losing braces", () => {
  const source = String.raw`\begin{tabular}{ll}\multicolumn{2}{c}{{Literal}} \\ \end{tabular}`;
  const cleared = edit(source, "Literal", "");
  assert.equal(cleared, source.replace("Literal", ""));
  const parsed = parseDocument(cleared, "latex"), field = parsed.fields.find(field => field.text === "");
  assert.ok(field);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 0, text: "Refilled" });
  assert.equal(plan?.source, source.replace("Literal", "Refilled"));
});
test("unknown widths, macros, multirows and unproven row totals keep span bodies protected", () => {
  const rows = [
    ["lll", String.raw`\multicolumn{2}{c}{Secret} \\`],
    ["ll", String.raw`\multicolumn{3}{c}{Secret} \\`],
    ["lX", String.raw`\multicolumn{2}{c}{Secret} \\`],
    ["p{3cm}l", String.raw`\multicolumn{2}{c}{Secret} \\`],
    ["ll", String.raw`\multicolumn{2}{p{3cm}}{Secret} \\`],
    ["ll", String.raw`\multicolumn{1}{c}{Secret} & \unknown{Cell} \\`],
    ["ll", String.raw`\multicolumn{1}{c}{Secret} & \multirow{2}{*}{Cell} \\`],
    ["ll", String.raw`\multicolumn{2}{c}{\unknown{Secret}} \\`],
  ];
  for (const [columns, row] of rows) {
    const source = `\\begin{tabular}{${columns}}${row}\\end{tabular}`;
    assert.equal(parseDocument(source, "latex").fields.some(field => field.text.includes("Secret")), false, columns);
  }
  for (const definition of [String.raw`\renewcommand{\multicolumn}[3]{#3}`, String.raw`\def\multicolumn#1#2#3{#3}`, String.raw`\newcolumntype{l}{c}`]) {
    const source = definition + "\n" + String.raw`\begin{tabular}{ll}\multicolumn{2}{c}{Secret} \\ \end{tabular}`;
    assert.equal(parseDocument(source, "latex").fields.some(field => field.text.includes("Secret")), false);
  }
});

test("escaped punctuation in a span or neighbor preserves proven span ownership", () => {
  const initial = String.raw`\begin{tabular}{lll}\multicolumn{2}{c}{Pooled} & Count \\ \end{tabular}`;
  for (const word of ["Pooled", "Count"]) for (const character of ["&", "%"]) {
    const source = edit(initial, word, "New"), parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.text === "New");
    const changed = planEdit(parsed, { kind: "replace", id: field.id, from: 1, to: 1, text: character });
    assert.equal(changed?.source, source.replace("New", "N\\" + character + "ew"));
    const fresh = parseDocument(changed.source, "latex"), table = tables(fresh.blocks)[0];
    assert.equal(table.children[0].children[0].colspan, 2);
    assert.ok(fresh.fields.some(field => field.value === character));
    const rest = fresh.fields.find(field => field.text === "ew");
    assert.ok(rest);
    assert.equal(planEdit(fresh, { kind: "replace", id: rest.id, from: 0, to: 2, text: "ext" })?.source, changed.source.replace("ew", "ext"));
  }
});
