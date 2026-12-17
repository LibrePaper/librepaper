import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const rows = "Name & Share \\\\\nFirst & 10 \\\\\nSecond & 20 \\\\\n";
const FIRST = 1, SECOND = 2;
const after = "\nAfter the table.\n";
const tabular = body => `\\begin{tabular}{lr}\n${body}\\end{tabular}\n`;
const kinds = {
  tabular: body => tabular(body) + after,
  tabularx: body => `\\begin{tabularx}{\\textwidth}{Xr}\n${body}\\end{tabularx}\n${after}`,
  longtable: body => `\\begin{longtable}{lr}\n${body}\\end{longtable}\n${after}`,
  "a captioned longtable": body => `\\begin{longtable}{lr}\n\\caption{Shares}\\\\\n${body}\\end{longtable}\n${after}`,
  "a table float": body => `\\begin{table}\n\\centering\n\\caption{Shares}\n${tabular(body)}\\end{table}\n${after}`,
  threeparttable: body => `\\begin{threeparttable}\n\\caption{Shares}\n${tabular(body)}\\begin{tablenotes}\n\\item Note\n\\end{tablenotes}\n\\end{threeparttable}\n${after}`,
  "a resized table float": body => `\\begin{table}\n\\centering\n\\caption{Shares}\n\\resizebox{\\textwidth}{!}{\n${tabular(body)}}\n\\end{table}\n${after}`,
};

// The document the editor maps for the next edit: a fresh parse of the
// committed source, reconciled with the live document.
function snapshotDoc({ source, state }) {
  const json = parse(source, "latex");
  if (state) exposeCommittedTableSpaces(json, state.doc);
  return schema.nodeFromJSON(json);
}

function open(source) {
  assert.equal(serialize(parse(source, "latex"), "latex"), source);
  return { source, state: EditorState.create({ schema, doc: snapshotDoc({ source }) }) };
}

function findTable(doc) {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.type.name === "table") found = { node, pos }; });
  return found;
}

function cellAt(doc, row, column = 0) {
  const table = findTable(doc);
  assert.ok(table, "the source has an editable table");
  let pos = table.pos + 1;
  for (let r = 0; r < row; r++) pos += table.node.child(r).nodeSize;
  pos++;
  for (let c = 0; c < column; c++) pos += table.node.child(row).child(c).nodeSize;
  return { from: pos + 2, size: table.node.child(row).child(column).firstChild.content.size };
}

const agree = session => {
  const doc = snapshotDoc(session);
  assert.equal(doc.content.size, session.state.doc.content.size, `parsed and live positions agree for ${JSON.stringify(session.source)}`);
  return doc;
};

// Plan one transaction as editor.js does. The new source and state are committed
// first; a change of hidden source then updates the live document from the new parse.
function commit(session, tr) {
  const { source, state } = session;
  const doc = agree(session), next = state.apply(tr);
  const plan = planTransaction({ before: state, after: next, source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.reason, undefined, `edit is planned in ${JSON.stringify(source)}`);
  const committed = { source: plan.source, state: next };
  const parsed = agree(committed);
  if (transactionChangesContextDefinition([tr], "latex")) committed.state = next.apply(applyProjectionUpdate(next.tr, parsed).setMeta("addToHistory", false));
  return committed;
}

const type = (session, row, column, text, offset = cellAt(session.state.doc, row, column).size) =>
  commit(session, session.state.tr.insertText(text, cellAt(session.state.doc, row, column).from + offset));
const remove = (session, row, column, from, to) => {
  const cell = cellAt(session.state.doc, row, column);
  return commit(session, session.state.tr.delete(cell.from + from, cell.from + to));
};

// One edit in another cell and one in the paragraph after the table.
function editElsewhere(session) {
  const { source } = session;
  session = type(session, SECOND, 1, "5");
  assert.equal(session.source, source.replace("& 20", "& 205"));
  let at = 0;
  session.state.doc.descendants((node, pos) => { if (node.isText && node.text.startsWith("After")) at = pos; });
  session = commit(session, session.state.tr.insertText("Now ", at));
  assert.equal(session.source, source.replace("& 20", "& 205").replace("After", "Now After"));
}

for (const [name, build] of Object.entries(kinds)) {
  const source = build(rows);

  test(`a percent typed in ${name} leaves later edits possible`, () => {
    let session = open(source), typed = "";
    for (const char of " 5% of all") {
      session = type(session, FIRST, 0, char);
      typed += char === "%" ? "\\%" : char;
      assert.equal(session.source, source.replace("First", `First${typed}`));
    }
    editElsewhere(session);
  });

  test(`a percent in an opened ${name} is editable, deleted and typed again`, () => {
    const percent = source.replace("First & 10", "First 5\\% & 10\\%");
    editElsewhere(open(percent));
    let session = remove(open(percent), FIRST, 1, 2, 3);
    assert.equal(session.source, source.replace("First & 10", "First 5\\% & 10"));
    session = type(session, FIRST, 1, "%");
    assert.equal(session.source, percent);
    session = remove(session, FIRST, 1, 2, 3);
    assert.equal(session.source, source.replace("First & 10", "First 5\\% & 10"));
    editElsewhere(type(session, FIRST, 1, "%"));
  });

  test(`a typed percent in ${name} is deleted and typed again`, () => {
    let session = type(open(source), FIRST, 1, "%");
    session = remove(session, FIRST, 1, 2, 3);
    assert.equal(session.source, source);
    session = type(session, FIRST, 1, "%");
    assert.equal(session.source, source.replace("& 10", "& 10\\%"));
    editElsewhere(session);
  });

  test(`a comment after a row end in ${name} stays a comment`, () => {
    const commented = source.replace("10 \\\\\n", "10\\% \\\\% 5% & more\n");
    const session = open(commented);
    assert.equal(findTable(session.state.doc).node.childCount, 3);
    assert.equal(session.state.doc.textContent.includes("more"), false);
    editElsewhere(session);
  });

  test(`a row length in ${name} still keeps the table as exact source`, () => {
    assert.equal(Boolean(findTable(open(source.replace("10 \\\\", "10\\% \\\\")).state.doc)), true);
    for (const end of ["\\\\[2pt]", "\\\\ [2pt]"]) {
      assert.equal(Boolean(findTable(open(source.replace("10 \\\\", `10\\% ${end}`)).state.doc)), false);
    }
  });

  test(`formulas with their own row ends in ${name} leave the table editable`, () => {
    for (const formula of [String.raw`$\substack{a\\[2pt]b}$`, String.raw`$\begin{pmatrix} a & b \\ c & d \end{pmatrix}$`,
      String.raw`$\begin{cases} a & b \\[2pt] c & d \end{cases}$`]) {
      const session = open(source.replace("First", () => formula));
      assert.equal(findTable(session.state.doc).node.childCount, 3);
      editElsewhere(session);
    }
  });
}

test("an environment outside a formula and an unescaped percent keep the table as exact source", () => {
  for (const cell of [String.raw`\begin{minipage}{2cm}a\end{minipage}`, String.raw`\begin{pmatrix} a \end{pmatrix}`,
    String.raw`$\begin{minipage}{2cm}a\end{minipage}$`, String.raw`\verb|5%|`]) {
    assert.equal(Boolean(findTable(open(tabular(rows.replace("First", () => cell))).state.doc)), false);
  }
});

for (const name of ["tabular", "longtable", "a resized table float"]) {
  const source = kinds[name](rows);

  test(`spaces typed after a cell with native blanks in ${name} leave later edits possible`, () => {
    for (const indent of ["\\ \\ ", "~~", "\\,", "\\;"]) {
      const indented = source.replace("First", `${indent}First`);
      let session = open(indented), typed = "";
      for (const char of " of all") {
        session = type(session, FIRST, 0, char);
        typed += char;
        assert.equal(session.source, indented.replace("First", `First${typed}`));
      }
      editElsewhere(session);
    }
  });

  test(`a special character that replaces a citation in ${name} is escaped`, () => {
    const cited = source.replace("First", "First \\cite{one} \\cite{two}");
    for (const char of ["&", "%", "#", "_", "$", "{"]) {
      let session = open(cited);
      for (const [offset, key] of [[6, "one"], [8, "two"]]) {
        const { source: previous, state } = session, { from } = cellAt(state.doc, FIRST);
        session = commit(session, state.tr.insertText(char, from + offset, from + offset + 1));
        assert.equal(session.source, previous.replace(`\\cite{${key}}`, () => `\\${char}`));
      }
      assert.equal(findTable(session.state.doc).node.child(FIRST).childCount, 2);
      editElsewhere(session);
    }
  });
}

test("a group's own braces stay exact when a citation beside it is replaced", () => {
  const source = kinds.tabular(rows.replace("First", "{First} \\cite{one}"));
  const session = open(source), cell = cellAt(session.state.doc, FIRST);
  const edited = commit(session, session.state.tr.insertText("&", cell.from + cell.size - 1, cell.from + cell.size));
  assert.equal(edited.source, source.replace("\\cite{one}", "\\&"));
  editElsewhere(edited);
});
