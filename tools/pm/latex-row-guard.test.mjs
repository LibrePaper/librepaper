import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const rows = String.raw`Name & Mean \\
Income & 2 \\
  Age & 3 \\
 & 4 \\
\midrule
Total & 5 \\
`;
const INCOME = 1, AGE = 2, BLANK = 3, TOTAL = 4;
const after = "\nAfter the table.\n";
const kinds = {
  tabular: body => `\\begin{tabular}{lr}\n${body}\\end{tabular}\n${after}`,
  "tabular*": body => `\\begin{tabular*}{\\textwidth}{lr}\n${body}\\end{tabular*}\n${after}`,
  tabularx: body => `\\begin{tabularx}{\\textwidth}{Xr}\n${body}\\end{tabularx}\n${after}`,
  longtable: body => `\\begin{longtable}{lr}\n${body}\\end{longtable}\n${after}`,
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
  return { from: pos + 2, text: table.node.child(row).child(column).textContent };
}

function agree(session) {
  const doc = snapshotDoc(session);
  assert.equal(doc.content.size, session.state.doc.content.size, `positions agree for ${JSON.stringify(session.source)}`);
  assert.equal(doc.textContent, session.state.doc.textContent, `text agrees for ${JSON.stringify(session.source)}`);
  return doc;
}

// Plan one transaction as editor.js does. The new source and state are committed
// first; a change of hidden source then updates the live document from the new parse.
function commit(session, tr) {
  const { source, state } = session;
  const doc = agree(session), next = state.apply(tr);
  const plan = planTransaction({ before: state, after: next, source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.reason, undefined, `edit is planned in ${JSON.stringify(source)}`);
  const committed = { source: plan.source, state: next, tr };
  if (transactionChangesContextDefinition([tr], "latex")) {
    committed.state = next.apply(applyProjectionUpdate(next.tr, snapshotDoc(committed)).setMeta("addToHistory", false));
  }
  agree(committed);
  return committed;
}

const type = (session, row, text, offset = 0, column = 0) =>
  commit(session, session.state.tr.insertText(text, cellAt(session.state.doc, row, column).from + offset));
const remove = (session, row, from, to) => {
  const cell = cellAt(session.state.doc, row);
  return commit(session, session.state.tr.delete(cell.from + from, cell.from + to));
};

// The inverse of the last transaction, as ProseMirror's history applies it.
function undo(session) {
  const back = session.state.tr, { tr } = session;
  for (let i = tr.steps.length - 1; i >= 0; i--) back.step(tr.steps[i].invert(tr.docs[i]));
  return commit(session, back);
}

// One edit in another cell and one in the paragraph after the table, then a reopened file.
function editElsewhere(session) {
  const { source } = session, shown = session.state.doc.textContent;
  assert.equal(open(source).state.doc.textContent.replace(/\s/g, ""), shown.replace(/\s/g, ""));
  session = type(session, TOTAL, "0", 1, 1);
  assert.equal(session.source, source.replace("& 5", "& 50"));
  let at = 0;
  session.state.doc.descendants((node, pos) => { if (node.isText && node.text.startsWith("After")) at = pos; });
  session = commit(session, session.state.tr.insertText("Now ", at));
  assert.equal(session.source, source.replace("& 5", "& 50").replace("After", "Now After"));
}

for (const [name, build] of Object.entries(kinds)) {
  const source = build(rows), as = text => source.replace("Income", text);

  test(`text with a star or bracket first is typed key by key in ${name}`, () => {
    for (const text of ["*", "** p", "[0.1]"]) {
      let session = open(source), typed = "";
      for (const char of text) {
        session = type(session, INCOME, char, typed.length);
        typed += char;
        assert.equal(session.source, as(`{}${typed}Income`));
        assert.equal(cellAt(session.state.doc, INCOME).text, `${typed}Income`);
      }
      editElsewhere(session);
      editElsewhere(type(session, INCOME, "x"));
      // The braces stay when the star goes, and print nothing.
      session = undo(type(session, INCOME, "x"));
      session = remove(session, INCOME, 0, text.length);
      assert.equal(session.source, as("{}Income"));
      editElsewhere(session);
      assert.equal(type(session, INCOME, "*").source, as("{}*Income"));
    }
  });

  test(`a pasted star, and one left first by a deletion, in ${name}`, () => {
    const pasted = open(source);
    editElsewhere(commit(pasted, pasted.state.tr.insertText("** p < 0.05 ", cellAt(pasted.state.doc, INCOME).from).setMeta("paste", true)));
    const deleted = remove(open(as("a*b")), INCOME, 0, 1);
    assert.equal(deleted.source, as("{}*b"));
    editElsewhere(deleted);
    const restored = undo(deleted);
    assert.equal(restored.source, as("{}a*b"));
    editElsewhere(restored);
    const atom = remove(open(as("$x$*b")), INCOME, 0, 1);
    assert.equal(atom.source, as("{}*b"));
    editElsewhere(atom);
  });

  test(`a blank, indented or emptied first cell takes a star in ${name}`, () => {
    let session = type(open(source), BLANK, "*");
    assert.equal(session.source, source.replace("\n & 4", "\n {}*& 4"));
    editElsewhere(session);
    session = remove(session, BLANK, 0, 1);
    assert.equal(session.source, source.replace("\n & 4", "\n {}& 4"));
    editElsewhere(session);
    session = type(remove(open(source), AGE, 0, 3), AGE, "*");
    assert.equal(session.source, source.replace("Age", "{}*"));
    editElsewhere(session);
  });

  test(`spaces around a star or a handwritten {} in ${name} leave later edits possible`, () => {
    const spaced = type(type(open(source), INCOME, " "), INCOME, "*", 1);
    assert.equal(spaced.source, as(" {}*Income"));
    editElsewhere(spaced);
    for (const cell of ["{}x*b", "{}*b"]) {
      let session = open(as(cell));
      assert.equal(cellAt(session.state.doc, INCOME).text, cell.slice(2));
      session = type(session, INCOME, " ");
      assert.equal(session.source, as(cell.replace("{}", "{} ")));
      session = type(session, INCOME, "y", 1);
      assert.equal(session.source, as(cell.replace("{}", "{} y")));
      editElsewhere(session);
    }
  });

  test(`a star after a line break inside a cell in ${name}`, () => {
    const broken = String.raw`\makecell{Net\\income}`;
    let session = type(open(as(broken)), INCOME, "*", 4);
    assert.equal(session.source, as(broken.replace("income", "{}*income")));
    editElsewhere(session);
    session = remove(session, INCOME, 4, 5);
    assert.equal(session.source, as(broken.replace("income", "{}income")));
    editElsewhere(session);
  });

  test(`two rows changed at once in ${name}`, () => {
    const session = open(source), { tr } = session.state;
    tr.insertText("*", cellAt(tr.doc, INCOME).from);
    tr.insertText("[", cellAt(tr.doc, AGE).from);
    const both = commit(session, tr);
    assert.equal(both.source, as("{}*Income").replace("Age", "{}[Age"));
    editElsewhere(both);
  });

  test(`no guard in the first row or a later column, and one after a booktabs rule, in ${name}`, () => {
    assert.equal(type(open(source), 0, "*").source, source.replace("Name", "*Name"));
    assert.equal(type(open(source), INCOME, "*", 0, 1).source, source.replace("& 2", "& *2"));
    assert.equal(type(open(source), TOTAL, "[").source, source.replace("Total", "{}[Total"));
  });
}

test("a star after a line end inside bold prose gets no guard, so the text stays bold", () => {
  const source = "A \\textbf{Net\\\\\nincome} b.\n", session = open(source);
  let at = null;
  session.state.doc.descendants((node, pos) => { if (node.isText && node.text.includes("income")) at = pos + node.text.indexOf("income"); });
  assert.equal(commit(session, session.state.tr.insertText("*", at)).source, source.replace("income", "*income"));
});

test("a comment or CRLF between the row end and the star", () => {
  for (const source of [kinds.tabular(rows).replace("Mean \\\\\n", "Mean \\\\ % 5% note\n"), kinds.tabular(rows).replaceAll("\n", "\r\n")]) {
    const session = type(open(source), INCOME, "*");
    assert.equal(session.source, source.replace("Income", "{}*Income"));
    editElsewhere(session);
  }
});

test("a deliberate starred row end stays, and one with a length keeps the table as exact source", () => {
  const source = kinds.tabular(rows), starred = source.replace("Mean \\\\", "Mean \\\\*");
  const session = type(open(starred), INCOME, "[");
  assert.equal(session.source, starred.replace("Income", "{}[Income"));
  editElsewhere(session);
  for (const end of ["\\\\*[2pt]", "\\\\* [2pt]", "\\\\*\n[2pt]"]) {
    assert.equal(Boolean(findTable(open(source.replace("Mean \\\\", `Mean ${end}`)).state.doc)), false);
  }
});
