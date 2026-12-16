import assert from "node:assert/strict";
import test from "node:test";
import { parseTable, serializeTable, tableCellRanges } from "../../src/lib/prosemirror/tables.js";

const editCell = (table, row, column, value) => {
  const cell = table.content[row].content[column];
  const paragraph = cell.content[0];
  paragraph.content = [{ type: "text", text: value }];
  return cell;
};

test("LaTeX column separators and decorators stay byte-exact while cells edit", () => {
  const source = "\\begin{tabular}{@{}>{\\bfseries}l@{ : }S[table-format=1.3]@{}}\nMean & 4.2 \\\\\n\\end{tabular}";
  const table = parseTable(source, "latex");
  assert.ok(table);
  assert.equal(table.attrs.columnSpec, "@{}>{\\bfseries}l@{ : }S[table-format=1.3]@{}");
  editCell(table, 0, 1, "5.6");
  assert.equal(serializeTable(table, "latex"), source.replace("4.2", "5.6"));
});

test("tabularx X columns and array p columns expose cells", () => {
  const source = "\\begin{tabularx}{\\linewidth}{>{\\raggedright\\arraybackslash}p{4cm} X r}\nDescription & Definition & Mean \\\\\nAge & Respondent age in years & 42.1 \\\\\n\\end{tabularx}";
  const table = parseTable(source, "latex");
  assert.ok(table);
  assert.equal(table.attrs.environment, "tabularx");
  assert.equal(tableCellRanges(table).length, 6);
  editCell(table, 1, 1, "Age at interview");
  assert.equal(serializeTable(table, "latex"), source.replace("Respondent age in years", "Age at interview"));
});

test("multirow content is editable and covered source cells stay hidden", () => {
  const source = "\\begin{tabular}{ll}\n\\multirow[t]{2}{2cm}{B} & Probit \\\\\n                         & Tobit \\\\\n\\end{tabular}";
  const table = parseTable(source, "latex");
  assert.ok(table);
  const cells = tableCellRanges(table);
  assert.equal(cells[0].node.attrs.rowspan, 2);
  assert.equal(cells[2].node.attrs.coveredByRowspan, true);
  editCell(table, 0, 0, "Panel B");
  assert.equal(serializeTable(table, "latex"), source.replace("{B}", "{Panel B}"));
});

test("resizebox wrappers retain comments, dimensions and tabular spelling", () => {
  const source = "\\resizebox{0.8\\linewidth}{!}{%\n  \\begin{tabular}{lr}\n  Age & 42 \\\\\n  \\end{tabular}%\n}";
  const table = parseTable(source, "latex");
  assert.ok(table);
  editCell(table, 0, 0, "Age group");
  assert.equal(serializeTable(table, "latex"), source.replace("Age", "Age group"));
});

test("unknown column syntax and malformed wrappers fall back safely", () => {
  assert.equal(parseTable("\\begin{tabular}{Q}\nA \\\\\n\\end{tabular}", "latex"), null);
  assert.equal(parseTable("\\resizebox{\\linewidth}{!}{\\begin{tabular}{lr}A & B\\end{tabular}", "latex"), null);
});
