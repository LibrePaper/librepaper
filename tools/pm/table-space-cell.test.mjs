import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

// The document the editor maps for the next edit: a fresh parse of the
// committed source, reconciled with the live document, which stays as it is.
function snapshotDoc({ source, format, state }) {
  const json = parse(source, format);
  if (state) exposeCommittedTableSpaces(json, state.doc);
  return schema.nodeFromJSON(json);
}

function open(source, format) {
  const doc = snapshotDoc({ source, format });
  return { source, format, state: EditorState.create({ schema, doc }) };
}

function cellAt(doc, row, column) {
  let table = null, tablePos = 0;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  assert.ok(table, "the source has an editable table");
  let pos = tablePos + 1;
  for (let r = 0; r < row; r++) pos += table.child(r).nodeSize;
  pos++;
  for (let c = 0; c < column; c++) pos += table.child(row).child(c).nodeSize;
  return { from: pos + 2, text: table.child(row).child(column).textContent };
}

// Plan one transaction as the editor does and return the next session.
function commit(session, tr) {
  const { source, format, state } = session;
  const doc = snapshotDoc(session);
  assert.equal(doc.content.size, state.doc.content.size, `parsed and live positions agree for ${JSON.stringify(source)}`);
  assert.equal(doc.textContent, state.doc.textContent, `parsed and live text agree for ${JSON.stringify(source)}`);
  const after = state.apply(tr);
  const plan = planTransaction({
    before: state, after, source, format, map: createPositionMap(doc, source, format), transactions: [tr],
  });
  assert.equal(plan.reason, undefined, `edit is planned in ${JSON.stringify(source)}`);
  return { source: plan.source, format, state: after };
}

function type(session, [row, column], text, offset = null) {
  const cell = cellAt(session.state.doc, row, column);
  return commit(session, session.state.tr.insertText(text, cell.from + (offset ?? cell.text.length)));
}

function remove(session, [row, column], from, to) {
  const cell = cellAt(session.state.doc, row, column);
  return commit(session, session.state.tr.delete(cell.from + from, cell.from + to));
}

// Apply the inverse of one transaction, as ProseMirror's history would.
function undo(session, tr) {
  const back = session.state.tr;
  for (let i = tr.steps.length - 1; i >= 0; i--) back.step(tr.steps[i].invert(tr.docs[i]));
  return commit(session, back);
}

const MARKDOWN = ["markdown", "quarto"];
const pipe = body => `| A | B |\n|---|---|\n${body}\n`;

test("one space, a second space and a letter follow the caret in an empty pipe cell", () => {
  for (const format of MARKDOWN) {
    let session = open(pipe("| a |  |\n| b | c |"), format);
    session = type(session, [1, 1], " ");
    assert.equal(session.source, "| A | B |\n|---|---|\n| a |   |\n| b | c |\n");
    session = type(session, [1, 1], " ");
    assert.equal(session.source, "| A | B |\n|---|---|\n| a |    |\n| b | c |\n");
    session = type(session, [1, 1], "x");
    assert.equal(session.source, "| A | B |\n|---|---|\n| a |   x |\n| b | c |\n");
    session = type(session, [1, 1], "y");
    assert.equal(session.source, "| A | B |\n|---|---|\n| a |   xy |\n| b | c |\n");
  }
});

test("a letter lands at the left edge or between typed spaces", () => {
  let session = type(open(pipe("| a |  |"), "markdown"), [1, 1], "  ");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |    |\n");
  assert.equal(type(session, [1, 1], "x", 0).source, "| A | B |\n|---|---|\n| a | x   |\n");
  assert.equal(type(session, [1, 1], "x", 1).source, "| A | B |\n|---|---|\n| a |  x  |\n");
  assert.equal(type(session, [1, 1], "x", 2).source, "| A | B |\n|---|---|\n| a |   x |\n");
});

test("cells written with no space or one space keep their own padding", () => {
  let session = type(open(pipe("| a ||\n| b | c |"), "markdown"), [1, 1], " ");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a | |\n| b | c |\n");
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a | x|\n| b | c |\n");
  session = type(session, [2, 1], "d");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a | x|\n| b | cd |\n");

  session = type(open(pipe("| a | |\n| b | c |"), "markdown"), [1, 1], " ");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |  |\n| b | c |\n");
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |  x|\n| b | c |\n");
});

test("a space in one cell leaves edits in every other cell exact", () => {
  for (const format of MARKDOWN) {
    let session = type(open(pipe("| a |  |\n| b | c |"), format), [1, 1], " ");
    session = type(session, [2, 1], "d");
    assert.equal(session.source, "| A | B |\n|---|---|\n| a |   |\n| b | cd |\n");
    session = type(session, [1, 0], "e");
    assert.equal(session.source, "| A | B |\n|---|---|\n| ae |   |\n| b | cd |\n");
    session = type(session, [0, 1], "f");
    assert.equal(session.source, "| A | Bf |\n|---|---|\n| ae |   |\n| b | cd |\n");
    session = type(session, [1, 1], "x");
    assert.equal(session.source, "| A | Bf |\n|---|---|\n| ae |  x |\n| b | cd |\n");
  }
});

test("two cells can hold only spaces at once", () => {
  let session = open(pipe("|  |  |\n| b | c |"), "markdown");
  session = type(session, [1, 0], " ");
  session = type(session, [1, 1], " ");
  assert.equal(session.source, "| A | B |\n|---|---|\n|   |   |\n| b | c |\n");
  session = type(session, [1, 0], "x");
  session = type(session, [1, 1], "y");
  assert.equal(session.source, "| A | B |\n|---|---|\n|  x |  y |\n| b | c |\n");
});

test("a typed letter or space can be deleted again", () => {
  const source = "| A | B |\n|---|---|\n| a |  |\n| b | c |\n";
  let session = type(type(open(source, "markdown"), [1, 1], " "), [1, 1], "x");
  session = remove(session, [1, 1], 1, 2);
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |   |\n| b | c |\n");
  session = remove(session, [1, 1], 0, 1);
  assert.equal(session.source, source);
  session = type(session, [1, 1], "z");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a | z |\n| b | c |\n");
});

test("deleting a cell's text but not its typed space keeps the cell editable", () => {
  let session = type(open(pipe("| a | x |\n| b | c |"), "markdown"), [1, 1], " ");
  assert.equal(session.source, "| A | B |\n|---|---|\n| a | x  |\n| b | c |\n");
  session = remove(session, [1, 1], 0, 1);
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |   |\n| b | c |\n");
  assert.equal(type(session, [2, 1], "d").source, "| A | B |\n|---|---|\n| a |   |\n| b | cd |\n");
  assert.equal(type(session, [1, 1], "y").source, "| A | B |\n|---|---|\n| a |  y |\n| b | c |\n");
});

test("header cells accept a space and then text", () => {
  for (const format of MARKDOWN) {
    let session = open("|  | B |\n|---|---|\n| a | b |\n", format);
    session = type(session, [0, 0], " ");
    assert.equal(session.source, "|   | B |\n|---|---|\n| a | b |\n");
    session = type(session, [1, 1], "c");
    assert.equal(session.source, "|   | B |\n|---|---|\n| a | bc |\n");
    session = type(session, [0, 0], "x");
    assert.equal(session.source, "|  x | B |\n|---|---|\n| a | bc |\n");
  }
});

test("reverse transactions restore the exact source", () => {
  const source = "| A | B |\n|---|---|\n| a |  |\n| b | c |\n";
  let session = open(source, "markdown");
  const space = session.state.tr.insertText(" ", cellAt(session.state.doc, 1, 1).from);
  session = commit(session, space);
  const letter = session.state.tr.insertText("x", cellAt(session.state.doc, 1, 1).from + 1);
  session = commit(session, letter);
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |  x |\n| b | c |\n");
  session = undo(session, letter);
  assert.equal(session.source, "| A | B |\n|---|---|\n| a |   |\n| b | c |\n");
  session = undo(session, space);
  assert.equal(session.source, source);
});

test("a pipe table inside a list item is reconciled too", () => {
  let session = open("- Item\n\n  | A | B |\n  |---|---|\n  | a |  |\n  | b | c |\n", "markdown");
  session = type(session, [1, 1], " ");
  assert.equal(session.source, "- Item\n\n  | A | B |\n  |---|---|\n  | a |   |\n  | b | c |\n");
  session = type(session, [2, 1], "d");
  assert.equal(session.source, "- Item\n\n  | A | B |\n  |---|---|\n  | a |   |\n  | b | cd |\n");
});

test("a LaTeX tabular inside an enumerate item is reconciled too", () => {
  let session = open("\\begin{enumerate}\n\\item Item\n\\begin{tabular}{lr}\nName & Value \\\\\nOLS &  \\\\\nProbit & 3 \\\\\n\\end{tabular}\n\\end{enumerate}", "latex");
  assert.equal(session.state.doc.firstChild.type.name, "ordered_list");
  session = type(session, [1, 1], " ");
  assert.equal(session.source, "\\begin{enumerate}\n\\item Item\n\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   \\\\\nProbit & 3 \\\\\n\\end{tabular}\n\\end{enumerate}");
  session = type(session, [2, 1], "4");
  assert.equal(session.source, "\\begin{enumerate}\n\\item Item\n\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   \\\\\nProbit & 34 \\\\\n\\end{tabular}\n\\end{enumerate}");
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "\\begin{enumerate}\n\\item Item\n\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   x\\\\\nProbit & 34 \\\\\n\\end{tabular}\n\\end{enumerate}");
});

test("grid cells spend padding on typed spaces and keep their width", () => {
  const grid = (cell, last = "b     ") =>
    `+-------+-------+\n| Name  | Notes |\n+=======+=======+\n| Alpha |${cell}|\n+-------+-------+\n| Beta  | ${last}|\n+-------+-------+\n`;
  let session = open(grid("       "), "markdown");
  session = type(session, [1, 1], " ");
  assert.equal(session.source, grid("       "), "a space over padding leaves the source unchanged");
  session = type(session, [2, 1], "c");
  assert.equal(session.source, grid("       ", "bc    "));
  session = type(session, [1, 1], "x");
  assert.equal(session.source, grid("  x    ", "bc    "));
  session = remove(session, [1, 1], 1, 2);
  assert.equal(session.source, grid("       ", "bc    "));
  session = remove(session, [1, 1], 0, 1);
  session = type(session, [1, 1], "y");
  assert.equal(session.source, grid(" y     ", "bc    "));
});

test("simple table cells keep the later columns in place", () => {
  let session = open("Item     Note     Price\n-------  -------  -------\nApple             1.20\nPear     ripe     0.85\n", "markdown");
  const blank = session.source;
  session = type(session, [1, 1], " ");
  assert.equal(session.source, blank);
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "Item     Note     Price\n-------  -------  -------\nApple      x      1.20\nPear     ripe     0.85\n");
  session = type(session, [2, 1], "r");
  assert.equal(session.source, "Item     Note     Price\n-------  -------  -------\nApple      x      1.20\nPear     riper    0.85\n");
});

test("LaTeX tabular cells accept a space and then text", () => {
  let session = open("\\begin{tabular}{lr}\nName & Value \\\\\nOLS &  \\\\\nProbit & 3 \\\\\n\\end{tabular}", "latex");
  session = type(session, [1, 1], " ");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   \\\\\nProbit & 3 \\\\\n\\end{tabular}");
  session = type(session, [2, 1], "4");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   \\\\\nProbit & 34 \\\\\n\\end{tabular}");
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\nOLS &   x\\\\\nProbit & 34 \\\\\n\\end{tabular}");
});

test("a space typed into a LaTeX row's blank first cell is not lost as indentation", () => {
  let session = open("\\begin{tabular}{lr}\nName & Value \\\\\n  & 3 \\\\\n\\end{tabular}", "latex");
  session = type(session, [1, 0], " ");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\n   & 3 \\\\\n\\end{tabular}");
  session = type(session, [1, 1], "4");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\n   & 34 \\\\\n\\end{tabular}");
  session = type(session, [1, 0], "x");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\n   x& 34 \\\\\n\\end{tabular}");
  session = type(session, [1, 0], "y");
  assert.equal(session.source, "\\begin{tabular}{lr}\nName & Value \\\\\n   xy& 34 \\\\\n\\end{tabular}");
});

test("a LaTeX multicolumn cell keeps its wrapper around typed spaces", () => {
  let session = open("\\begin{tabular}{lr}\n\\multicolumn{2}{c}{} \\\\\nOLS & 3 \\\\\n\\end{tabular}", "latex");
  session = type(session, [0, 0], " ");
  assert.equal(session.source, "\\begin{tabular}{lr}\n\\multicolumn{2}{c}{ } \\\\\nOLS & 3 \\\\\n\\end{tabular}");
  session = type(session, [1, 1], "4");
  assert.equal(session.source, "\\begin{tabular}{lr}\n\\multicolumn{2}{c}{ } \\\\\nOLS & 34 \\\\\n\\end{tabular}");
  session = type(session, [0, 0], "x");
  assert.equal(session.source, "\\begin{tabular}{lr}\n\\multicolumn{2}{c}{ x} \\\\\nOLS & 34 \\\\\n\\end{tabular}");
});

test("Typst table cells accept a space and then text inside their brackets", () => {
  let session = open("#table(\n  columns: 2,\n  [A], [],\n  [B], [c],\n)", "typst");
  session = type(session, [0, 1], " ");
  assert.equal(session.source, "#table(\n  columns: 2,\n  [A], [ ],\n  [B], [c],\n)");
  session = type(session, [1, 1], "d");
  assert.equal(session.source, "#table(\n  columns: 2,\n  [A], [ ],\n  [B], [cd],\n)");
  session = type(session, [0, 1], "x");
  assert.equal(session.source, "#table(\n  columns: 2,\n  [A], [ x],\n  [B], [cd],\n)");
});

// The separator space after a list-table marker is the cell's own padding.
const listTable = (cell, last = "Pear", newline = "\n") =>
  `::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -${cell}\n- - ${last}\n  - 0.90\n:::\n`.replaceAll("\n", newline);

test("a list-table cell accepts one space, a second space and a letter", () => {
  for (const newline of ["\n", "\r\n"]) {
    let session = open(listTable("\x20", "Pear", newline), "quarto");
    session = type(session, [1, 1], " ");
    assert.equal(session.source, listTable("\x20\x20", "Pear", newline));
    session = type(session, [1, 1], " ");
    assert.equal(session.source, listTable("\x20\x20\x20", "Pear", newline));
    session = type(session, [1, 1], "x");
    assert.equal(session.source, listTable("\x20\x20\x20x", "Pear", newline));
    session = type(session, [1, 1], "y");
    assert.equal(session.source, listTable("\x20\x20\x20xy", "Pear", newline));
  }
});

test("a space in one list-table cell leaves edits in another cell exact", () => {
  let session = type(open(listTable("\x20"), "quarto"), [1, 1], " ");
  session = type(session, [2, 0], "s");
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\n- - Pears\n  - 0.90\n:::\n");
  session = type(session, [1, 1], "x");
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -  x\n- - Pears\n  - 0.90\n:::\n");
});

test("a list-table cell emptied to its typed space can be retyped and reversed", () => {
  for (const newline of ["\n", "\r\n"]) {
    const original = listTable(" Red", "Pear", newline);
    let session = open(original, "quarto");
    const steps = [];
    const apply = tr => { steps.push(tr); session = commit(session, tr); };
    const at = () => cellAt(session.state.doc, 1, 1).from;
    apply(session.state.tr.insertText(" ", at() + 3));
    assert.equal(session.source, listTable(" Red\x20", "Pear", newline));
    apply(session.state.tr.delete(at(), at() + 3));
    assert.equal(session.source, listTable("\x20\x20", "Pear", newline));
    apply(session.state.tr.insertText("Blue", at()));
    assert.equal(session.source, listTable(" Blue\x20", "Pear", newline));
    const sources = [listTable("\x20\x20", "Pear", newline), listTable(" Red\x20", "Pear", newline), original];
    for (const expected of sources) {
      session = undo(session, steps.pop());
      assert.equal(session.source, expected);
    }
  }
});

test("a first list-table cell emptied to its typed space stays editable", () => {
  let session = type(open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - 1.20\n:::\n", "quarto"), [1, 0], " ");
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\x20\n  - 1.20\n:::\n");
  session = remove(session, [1, 0], 0, 5);
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- -\x20\x20\n  - 1.20\n:::\n");
  session = type(session, [0, 1], "s");
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Prices\n- -\x20\x20\n  - 1.20\n:::\n");
  session = type(session, [1, 0], "Pear");
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Prices\n- -  Pear\n  - 1.20\n:::\n");
});

test("an emptied paragraph after the table keeps a cell with a typed space editable", () => {
  const sources = {
    markdown: (cell, after) => `| A | B |\n|---|---|\n| a | ${cell} |\n\n${after}\n\nLast.\n`,
    latex: (cell, after) => `\\begin{tabular}{lr}\nName & Value \\\\\na & ${cell} \\\\\n\\end{tabular}\n\n${after}\n\nLast.\n`,
  };
  for (const [format, source] of Object.entries(sources)) {
    let session = type(open(source("3", "After."), format), [1, 1], " ");
    assert.equal(session.source, source("3 ", "After."));
    let from = null;
    session.state.doc.descendants((node, pos) => { if (node.isText && node.text === "After.") from = pos; });
    session = commit(session, session.state.tr.delete(from, from + 6));
    assert.equal(session.source, source("3 ", ""));

    // The emptied paragraph is only in the view, so the two documents differ in size from here on.
    const doc = snapshotDoc(session);
    assert.equal(session.state.doc.childCount, doc.childCount + 1);
    assert.equal(cellAt(doc, 1, 1).text, "3 ");
    const tr = session.state.tr.insertText("x", cellAt(session.state.doc, 1, 1).from + 2);
    const plan = planTransaction({
      before: session.state, after: session.state.apply(tr), source: session.source, format,
      map: createPositionMap(doc, session.source, format), transactions: [tr],
    });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source("3 x", ""));
  }
});
