import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeCell, serializeTable, tableCellRanges, tableNodeSpecs } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: { ...nodeSpecs, ...tableNodeSpecs }, marks: markSpecs });
const inline = text => text ? [{ type: "text", text }] : [];
const cases = [
  ["markdown", "| Name   | Value |\n|:-------|------:|\n| Alpha  | 1.20  |\n| Beta   | 0.85  |"],
  ["markdown", "Name | Value\n:---- | ----:\nAlpha | 1.20"],
  ["quarto", "| Name | Value |\n|------|------:|\n| Alpha | 1.20 |"],
  ["latex", String.raw`\begin{tabular}{lr}
\hline
Research \& Development & 42 \\
Sales & 37 \\
\hline
\end{tabular}`],
  ["typst", "#table(\n  columns: 2,\n  align: (left, right),\n  table.header[Name][Value],\n  [Alpha], [1.20],\n  [Beta], [0.85],\n)"],
];

function schemaTable(source, format) {
  const parsed = parseTable(source, format, { parseInline: inline });
  assert.ok(parsed, `${format} table parses`);
  return schema.nodeFromJSON(parsed);
}

function updateCell(table, needle, insert) {
  const doc = schema.node("doc", { format: table.attrs.format }, [table]);
  const state = EditorState.create({ schema, doc });
  let found = null;
  state.doc.descendants((node, pos) => {
    if (!found && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle) + needle.length;
  });
  assert.ok(Number.isInteger(found), `cell text ${needle} exists`);
  const tr = state.tr.insertText(insert, found);
  return tr.doc.child(0);
}

test("supported native tables round-trip byte for byte and map each cell interior", () => {
  for (const [format, source] of cases) {
    const table = schemaTable(source, format);
    assert.equal(serializeTable(table, format), source, `${format} serialization retains exact source`);
    const ranges = tableCellRanges(table);
    assert.ok(ranges.length >= 2, `${format} exposes cell ranges`);
    for (const range of ranges) {
      assert.equal(source.slice(range.from, range.to), range.raw, `${format} cell source span ${range.row}:${range.column}`);
      assert.equal(serializeCell(range.node, format), range.raw, `${format} unchanged cell keeps original spelling`);
    }
  }
});

test("cell edits replace only the selected cell content in each native format", () => {
  const edits = [
    ["markdown", cases[0][1], "Alpha", "Alpha!"],
    ["latex", cases[3][1], "Research \\& Development", "Research \\& Development!"],
    ["typst", cases[4][1], "Alpha", "Alpha!"],
  ];
  for (const [format, source, needle, expectedCell] of edits) {
    const table = schemaTable(source, format);
    const changed = updateCell(table, needle, "!");
    const result = serializeTable(changed, format);
    assert.equal(result, source.replace(needle, expectedCell), `${format} preserves all table syntax outside the cell`);
  }
});

test("Markdown empty cells accept text and edited pipes stay inside their cell", () => {
  const source = "| Metric | Value | Note |\n| --- | --- | --- |\n| Rate |  | plain |";
  const table = schemaTable(source, "markdown");
  const ranges = tableCellRanges(table);
  const empty = ranges.find(range => range.row === 1 && range.column === 1);
  assert(empty);
  assert.equal(serializeCell(empty.node, "markdown"), "  ", "empty cell retains its source whitespace until edited");
  const json = table.toJSON();
  json.content[1].content[1].content[0].content = [{ type: "text", text: "left|right" }];
  const edited = schema.nodeFromJSON(json);
  assert.equal(serializeTable(edited, "markdown"), source.replace("| Rate |  | plain |", "| Rate | left\\|right | plain |"));
});

test("table parsing declines ambiguous grids without dropping their original source", () => {
  const unsupported = [
    ["latex", String.raw`\begin{tabular}{lr}
\multicolumn{3}{c}{Summary} \\
\end{tabular}`],
    ["latex", String.raw`\begin{tabular}{lr}
\begin{minipage}{2cm}content\end{minipage} & 1 \\
\end{tabular}`],
    ["typst", "#table(columns: 2, [Name], table.cell(colspan: 2)[Value])"],
    ["typst", "#table(columns: rows.first().len(), ..rows.flatten())"],
    ["markdown", "| Name | Value |\n|------|------|\n| one | two | three |"],
  ];
  for (const [format, source] of unsupported) assert.equal(parseTable(source, format, { parseInline: inline }), null, format);
});
