import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = String.raw`\begin{document}
\begin{tabular}{ll}
A & B \\
X &  \\
Y & Z \\
\end{tabular}
\end{document}`;

function locateTable(doc) {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.type.name === "table") found = { node, pos }; });
  assert.ok(found, "tabular remains semantic");
  return found;
}

// As in editor.js: a fresh parse, reconciled with the padding of the live document.
function snapshotDoc(sourceText, live) {
  const json = parse(sourceText, "latex");
  exposeCommittedTableSpaces(json, live);
  return schema.nodeFromJSON(json);
}

function editCell(state, sourceText, rowIndex, columnIndex, expected, inserted) {
  const { node: table, pos: tablePos } = locateTable(state.doc);
  const row = table.child(rowIndex), cell = row.child(columnIndex);
  let rowOffset = 0;
  for (let i = 0; i < rowIndex; i++) rowOffset += table.child(i).nodeSize;
  let cellOffset = 0;
  for (let i = 0; i < columnIndex; i++) cellOffset += row.child(i).nodeSize;
  const cellPos = tablePos + 1 + rowOffset + 1 + cellOffset;
  const text = cell.firstChild.firstChild?.text || "";
  const offset = expected ? text.indexOf(expected) : 0;
  assert.notEqual(offset, -1, `cell [${rowIndex}, ${columnIndex}] contains ${JSON.stringify(expected)}`);
  const from = cellPos + 2 + offset;
  const tr = state.tr.replaceWith(from, from + expected.length, inserted ? schema.text(inserted) : []);
  const result = planTransaction({ before: state, after: state.apply(tr), source: sourceText, format: "latex",
    map: createPositionMap(snapshotDoc(sourceText, state.doc), sourceText, "latex"), transactions: [tr] });
  assert.ok(!result.reason, result.reason);
  return { state: state.apply(tr), source: result.source };
}

test("clearing and retyping the final cell preserves a multi-column LaTeX tabular row", () => {
  const { node: table } = locateTable(schema.nodeFromJSON(parse(source, "latex")));
  assert.equal(table.childCount, 3);
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(source, "latex")) });
  const cleared = editCell(state, source, 1, 0, "X", "");
  const emptySource = source.replace("X", "");
  assert.equal(cleared.source, emptySource);
  state = cleared.state;
  const retyped = editCell(state, emptySource, 1, 0, "", "X");
  assert.equal(retyped.source, source);
  const finalCell = editCell(retyped.state, retyped.source, 1, 1, "", "Q");
  // Text typed into a cell that was blank when parsed goes after its spaces.
  assert.equal(finalCell.source, source.replace("X &  ", "X &  Q"));
  assert.equal(locateTable(schema.nodeFromJSON(parse(finalCell.source, "latex"))).node.childCount, 3);
});

test("single-column explicitly terminated empty rows remain in the table", () => {
  const single = String.raw`\begin{tabular}{l}
X \\
Y \\
\end{tabular}`;
  const state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(single, "latex")) });
  const result = editCell(state, single, 0, 0, "X", "");
  const empty = single.replace("X", "");
  assert.equal(result.source, empty);
  assert.equal(locateTable(schema.nodeFromJSON(parse(empty, "latex"))).node.childCount, 2);
});

const tabular = (body, columns = "ll") => `\\begin{tabular}{${columns}}\n${body}\n\\end{tabular}`;
const open = sourceText => ({ source: sourceText,
  state: EditorState.create({ schema, doc: schema.nodeFromJSON(parse(sourceText, "latex")) }) });
const edit = (session, row, column, expected, inserted) =>
  editCell(session.state, session.source, row, column, expected, inserted);
const tableRows = sourceText => {
  const { node: table } = locateTable(schema.nodeFromJSON(parse(sourceText, "latex")));
  return Array.from({ length: table.childCount }, (_, r) =>
    Array.from({ length: table.child(r).childCount }, (_, c) => table.child(r).child(c).textContent).join("|"));
};

for (const [name, sourceText, row, column, count] of [
  ["an indented row", tabular("  A & B \\\\\n  X &  \\\\\n  Y & Z \\\\"), 1, 0, 3],
  ["a tab-indented row", tabular("\tA & B \\\\\n\tX\x20\x20& \\\\\n\tY & Z \\\\"), 1, 0, 3],
  ["a first row after a rule", tabular("\\hline X &  \\\\\nY & Z \\\\"), 0, 0, 2],
  ["a middle row's second cell", tabular("A & B \\\\\n & X \\\\\nY & Z \\\\"), 1, 1, 3],
  ["a last row", tabular("A & B \\\\\nX &  \\\\"), 1, 0, 2],
  ["a last row without a row end", tabular("A & B \\\\\nX & "), 1, 0, 2],
  ["a row followed by a rule", tabular("A & B \\\\ \\hline\nX &  \\\\ \\hline\nY & Z \\\\ \\hline"), 1, 0, 3],
  ["a last row followed by a rule", tabular("A & B \\\\\nX &  \\\\\n\\hline"), 1, 0, 2],
  ["a row covered by a multirow", tabular("\\multirow{2}{*}{A} & B \\\\\n & X \\\\\nY & Z \\\\"), 1, 1, 3],
  ["a padded multicolumn cell", tabular("A & B \\\\\n\\multicolumn{2}{c}{ X } \\\\\nY & Z \\\\"), 1, 0, 3],
  ["a single-column row", tabular("A \\\\\nX \\\\\nY \\\\", "l"), 1, 0, 3],
  ["a tabularx row", "\\begin{tabularx}{\\textwidth}{lX}\nA & B \\\\\nX &  \\\\\n\\end{tabularx}", 1, 0, 2],
]) {
  test(`clearing and retyping the only filled cell of ${name} restores the source`, () => {
    const cleared = edit(open(sourceText), row, column, "X", "");
    // The last X is the cell's: a tabularx column specification has one too.
    const at = sourceText.lastIndexOf("X");
    assert.equal(cleared.source, sourceText.slice(0, at) + sourceText.slice(at + 1));
    assert.equal(tableRows(cleared.source).length, count);
    const retyped = edit(cleared, row, column, "", "X");
    assert.equal(retyped.source, sourceText);
    assert.equal(tableRows(retyped.source).length, count);
  });
}

test("an edit in another cell between clearing and retyping stays exact", () => {
  const sourceText = tabular("  A & B \\\\\n  X &  \\\\\n  Y & Z \\\\");
  let session = edit(open(sourceText), 1, 0, "X", "");
  session = edit(session, 2, 1, "Z", "W");
  assert.equal(session.source, sourceText.replace("X", "").replace("Z", "W"));
  session = edit(session, 0, 0, "A", "C");
  assert.equal(session.source, sourceText.replace("X", "").replace("Z", "W").replace("A", "C"));
  session = edit(session, 1, 0, "", "X");
  assert.equal(session.source, sourceText.replace("Z", "W").replace("A", "C"));
});

test("a bare row end in a multi-column table stays source-only vertical space", () => {
  for (const body of ["A & B \\\\\n\\\\\nY & Z \\\\", "A & B \\\\ \\\\\nY & Z \\\\", "A & B \\\\ \\hline \\\\\nY & Z \\\\ \\hline"]) {
    const sourceText = tabular(body);
    assert.equal(tableRows(sourceText).join("/"), "A|B/Y|Z");
    assert.equal(serialize(parse(sourceText, "latex"), "latex"), sourceText);
    let session = edit(open(sourceText), 1, 0, "Y", "");
    assert.equal(session.source, sourceText.replace("Y", ""));
    session = edit(session, 0, 1, "B", "C");
    session = edit(session, 1, 0, "", "Y");
    assert.equal(session.source, sourceText.replace("B", "C"));
  }
});

test("unedited empty rows round-trip and a blank tail is not a row", () => {
  for (const [sourceText, rows] of [
    [tabular("A & B \\\\\n  &  \\\\\nY & Z \\\\"), "A|B/|/Y|Z"],
    [tabular("A \\\\\n\\\\\nY \\\\", "l"), "A//Y"],
    [tabular("A & B \\\\\n\n\\hline\n"), "A|B"],
    [tabular("A \\\\\n  ", "l"), "A"],
  ]) {
    assert.equal(tableRows(sourceText).join("/"), rows);
    assert.equal(serialize(parse(sourceText, "latex"), "latex"), sourceText);
  }
});

test("a table with nothing but bare row ends keeps its source", () => {
  const sourceText = tabular("\\\\\n\\\\");
  const doc = schema.nodeFromJSON(parse(sourceText, "latex"));
  let tables = 0;
  doc.descendants(node => { if (node.type.name === "table") tables++; });
  assert.equal(tables, 0);
  assert.equal(serialize(parse(sourceText, "latex"), "latex"), sourceText);
});
