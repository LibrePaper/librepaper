import assert from "node:assert/strict";
import test from "node:test";
import { planEdit } from "../../src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";

function editCell(source, before, text) {
  const snapshot = parseDocument(source, "latex");
  const cell = snapshot.fields.find(field => field.kind === "cell" && field.text === before);
  assert.ok(cell);
  const edit = planEdit(snapshot, { kind: "replace", id: cell.id, from: 0, to: before.length, text });
  assert.equal(edit?.source, source.replace(before, text));
  return snapshot;
}

test("LaTeX column separators and decorators stay byte-exact while cells edit", () => {
  const source = "\\begin{tabular}{@{}>{\\bfseries}l@{ : }S[table-format=1.3]@{}}\nMean & 4.2 \\\\\n\\end{tabular}";
  editCell(source, "4.2", "5.6");
});

test("tabularx X columns and array p columns expose cells", () => {
  const source = "\\begin{tabularx}{\\linewidth}{>{\\raggedright\\arraybackslash}p{4cm} X r}\nDescription & Definition & Mean \\\\\nAge & Respondent age in years & 42.1 \\\\\n\\end{tabularx}";
  const snapshot = editCell(source, "Respondent age in years", "Age at interview");
  assert.equal(snapshot.fields.filter(field => field.kind === "cell").length, 6);
});

test("editing beside a multirow preserves the command and empty source cell", () => {
  const source = "\\begin{tabular}{ll}\n\\multirow[t]{2}{2cm}{B} & Probit \\\\\n                         & Tobit \\\\\n\\end{tabular}";
  editCell(source, "Tobit", "Logit");
});

test("resizebox wrappers retain comments, dimensions and tabular spelling", () => {
  const source = "\\resizebox{0.8\\linewidth}{!}{%\n  \\begin{tabular}{lr}\n  Age & 42 \\\\\n  \\end{tabular}%\n}";
  editCell(source, "Age", "Age group");
});

test("unknown column syntax stays intact when editing a cell", () => {
  const source = "\\begin{tabular}{Q}\nA \\\\\n\\end{tabular}";
  editCell(source, "A", "B");
});

test("a malformed resizebox does not become a table", () => {
  const source = "\\resizebox{\\linewidth}{!}{\\begin{tabular}{lr}A & B\\end{tabular}";
  assert.equal(parseDocument(source, "latex").blocks.some(block => block.kind === "table"), false);
});
