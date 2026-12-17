import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { closeHistory, history, undo } from "prosemirror-history";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";
import { tableNavigationPlugin } from "../../web/src/lib/prosemirror/table-plugins.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function open(source, format = "quarto") {
  const doc = schema.nodeFromJSON(parse(source, format));
  return { source, format, state: EditorState.create({ schema, doc, plugins: [tableNavigationPlugin(), history()] }) };
}

// Start of the text in one cell of the document's only table.
function cellStart(doc, row, column) {
  let table = null, tablePos = 0;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  assert.ok(table, "the source has an editable table");
  let pos = tablePos + 1;
  for (let r = 0; r < row; r++) pos += table.child(r).nodeSize;
  pos++;
  for (let c = 0; c < column; c++) pos += table.child(row).child(c).nodeSize;
  return pos + 2;
}

// Apply one edit through the plugin's filter, then plan it as the editor does.
function commit(session, tr) {
  const { source, format, state } = session;
  const applied = state.applyTransaction(tr);
  assert.ok(applied.transactions.length > 0, `edit is accepted in ${JSON.stringify(source)}`);
  const json = parse(source, format);
  exposeCommittedTableSpaces(json, state.doc);
  const doc = schema.nodeFromJSON(json);
  assert.equal(doc.textContent, state.doc.textContent, "parsed and live text agree");
  const plan = planTransaction({
    before: state, after: applied.state, source, format, map: createPositionMap(doc, source, format),
    transactions: applied.transactions,
  });
  assert.equal(plan.reason, undefined, `edit is planned in ${JSON.stringify(source)}`);
  return { source: plan.source, format, state: applied.state };
}

const insert = ({ state }, [row, column], text, offset = 0) =>
  state.tr.insertText(text, cellStart(state.doc, row, column) + offset);
const remove = ({ state }, [row, column], from, to) => {
  const start = cellStart(state.doc, row, column);
  return state.tr.delete(start + from, start + to);
};

function refused({ state }, tr) {
  const applied = state.applyTransaction(tr);
  assert.equal(applied.transactions.length, 0, "the edit is refused");
  assert.ok(applied.state === state, "the live state is unchanged");
}

test("a fourth typed space is refused and later edits still work", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\n:::\n");
  for (let i = 0; i < 3; i++) session = commit(session, insert(session, [1, 1], " ", i));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
  refused(session, insert(session, [1, 1], " ", 3));
  session = commit(session, insert(session, [1, 0], "s", 5));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -\x20\x20\x20\x20\n:::\n");
  session = commit(session, insert(session, [1, 1], "x", 3));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -    x\n:::\n");
});

test("padding already in the source counts toward the limit", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\n:::\n");
  session = commit(session, insert(session, [1, 1], " "));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Red\n:::\n");
  refused(session, insert(session, [1, 1], " "));
  session = commit(session, insert(session, [1, 1], "s", 4));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Reds\n:::\n");
});

test("deleting a word trims the typed spaces that would pass the limit", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Red\n:::\n");
  session = commit(session, insert(session, [1, 1], " ", 3));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Red\x20\n:::\n");
  const typed = session;
  session = commit(session, closeHistory(remove(session, [1, 1], 0, 3)));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
  undo(session.state, tr => { session.state = session.state.apply(tr); });
  assert.equal(session.state.doc.textContent, typed.state.doc.textContent, "one undo restores the word and the spaces");
  session = commit(typed, remove(typed, [1, 1], 0, 3));
  session = commit(session, insert(session, [0, 1], "s", 5));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Prices\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
});

test("typed spaces on both sides of a deleted word are trimmed to the limit", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\n:::\n");
  session = commit(session, insert(session, [1, 1], " "));
  session = commit(session, insert(session, [1, 1], "  ", 4));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Red\x20\x20\n:::\n");
  session = commit(session, remove(session, [1, 1], 1, 4));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
  session = commit(session, insert(session, [1, 0], "s", 5));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -\x20\x20\x20\x20\n:::\n");
});

test("three extra spaces around a deleted word go in one transaction and one undo", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\n:::\n");
  session = commit(session, insert(session, [1, 1], " "));
  session = commit(session, insert(session, [1, 1], "   ", 4));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    Red\x20\x20\x20\n:::\n");
  const typed = session.state.doc.textContent;
  const applied = session.state.applyTransaction(closeHistory(remove(session, [1, 1], 1, 4)));
  assert.equal(applied.transactions.length, 2);
  assert.equal(applied.transactions[1].steps.length, 3);
  let undone = applied.state;
  undo(undone, tr => { undone = undone.apply(tr); });
  assert.equal(undone.doc.textContent, typed);
  session = commit(session, remove(session, [1, 1], 1, 4));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
  session = commit(session, insert(session, [1, 0], "s", 5));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -\x20\x20\x20\x20\n:::\n");
});

test("two cells emptied by one transaction are both trimmed", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- -    Apple\n  -    Red\n:::\n");
  session = commit(session, insert(session, [1, 0], "  ", 5));
  session = commit(session, insert(session, [1, 1], "   ", 3));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- -    Apple\x20\x20\n  -    Red\x20\x20\x20\n:::\n");
  const apple = cellStart(session.state.doc, 1, 0), red = cellStart(session.state.doc, 1, 1);
  const { plan, session: next } = commitBatch(session, [
    ({ state }) => state.tr.delete(red, red + 3).delete(apple, apple + 5),
  ]);
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, "::: {.list-table}\n- - Fruit\n  - Price\n- -\x20\x20\x20\x20\n  -\x20\x20\x20\x20\n:::\n");
  assert.ok(startsAreDistinct(plan.changes), "no two changes start at the same offset");
  assert.equal(commit(next, insert(next, [0, 1], "s", 5)).source,
    "::: {.list-table}\n- - Fruit\n  - Prices\n- -\x20\x20\x20\x20\n  -\x20\x20\x20\x20\n:::\n");
});

test("a tab among the spaces left by a deleted word is trimmed", () => {
  let session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - Red\n:::\n");
  session = commit(session, insert(session, [1, 1], " \t ", 3));
  session = commit(session, remove(session, [1, 1], 0, 3));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\n:::\n");
  session = commit(session, insert(session, [1, 1], "x", 1));
  assert.equal(session.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -  x\n:::\n");
});

test("deleting a word trims padding that came from the source", () => {
  for (const newline of ["\n", "\r\n"]) {
    const lines = text => text.replaceAll("\n", newline);
    let session = open(lines("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\x20\x20\n:::\n"));
    session = commit(session, remove(session, [1, 1], 0, 3));
    assert.equal(session.source, lines("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n"));
    refused(session, insert(session, [1, 1], " "));
    session = commit(session, insert(session, [1, 0], "s", 5));
    assert.equal(session.source, lines("::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -\x20\x20\x20\x20\n:::\n"));
    session = commit(session, insert(session, [1, 1], "x"));
    assert.equal(session.source, lines("::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  - x\x20\x20\x20\n:::\n"));
  }
});

// Plan several transactions at once, as the editor does after a refused commit.
function commitBatch(session, edits) {
  const { source, format } = session;
  let state = session.state;
  const transactions = [];
  for (const edit of edits) {
    const applied = state.applyTransaction(edit({ state }));
    assert.ok(applied.transactions.length > 0, "edit is accepted");
    transactions.push(...applied.transactions);
    state = applied.state;
  }
  const json = parse(source, format);
  exposeCommittedTableSpaces(json, session.state.doc);
  const doc = schema.nodeFromJSON(json);
  const plan = planTransaction({
    before: session.state, after: state, source, format, map: createPositionMap(doc, source, format), transactions,
  });
  return { plan, session: { source: plan.source, format, state } };
}

const startsAreDistinct = changes => new Set(changes.map(change => change.from)).size === changes.length;

test("every cell a batch empties is trimmed, not only the first changed cell", () => {
  const source = "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\x20\x20\n:::\n";
  const { plan, session } = commitBatch(open(source), [
    current => insert(current, [0, 0], "s", 5),
    current => remove(current, [1, 1], 0, 3),
  ]);
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, "::: {.list-table}\n- - Fruits\n  - Price\n- - Apple\n  -\x20\x20\x20\x20\n:::\n");
  assert.ok(startsAreDistinct(plan.changes), "no two changes start at the same offset");
  assert.equal(commit(session, insert(session, [1, 0], "s", 5)).source,
    "::: {.list-table}\n- - Fruits\n  - Price\n- - Apples\n  -\x20\x20\x20\x20\n:::\n");
});

test("text typed in front of a deleted word is planned as one change", () => {
  const source = "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   Red\x20\x20\n:::\n";
  const { plan, session } = commitBatch(open(source), [
    current => insert(current, [1, 1], "x"),
    current => remove(current, [1, 1], 1, 4),
  ]);
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -   x\x20\x20\n:::\n");
  assert.equal(plan.changes.length, 1);
  assert.equal(commit(session, insert(session, [1, 0], "s", 5)).source,
    "::: {.list-table}\n- - Fruit\n  - Price\n- - Apples\n  -   x\x20\x20\n:::\n");
});

test("deleting a row does not trim the spaces of the cell before it", () => {
  const source = "::: {.list-table}\n- - Fruit\n  - Price\x20\x20\x20\x20\x20\x20\n- - Apple\n  - 1.20\n- -\x20\n  - 0.90\n:::\n";
  const { plan } = commitBatch(open(source), [current => {
    const from = cellStart(current.state.doc, 1, 0) - 3, to = cellStart(current.state.doc, 2, 0) - 3;
    return current.state.tr.delete(from, to);
  }]);
  // Row deletion has no source plan of its own yet. It must stay refused
  // rather than turn into a change to the header cell's spaces.
  assert.equal(plan.source, undefined);
});

test("a cell that composition left too wide can still be narrowed", () => {
  const { state } = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\n:::\n");
  const wide = state.apply(insert({ state }, [1, 1], "     ").setMeta("composition", 1));
  refused({ state: wide }, insert({ state: wide }, [1, 1], " "));
  const typed = wide.applyTransaction(insert({ state: wide }, [1, 1], "x"));
  assert.ok(typed.transactions.length > 0, "an edit that does not widen the cell passes");
  const narrowed = wide.applyTransaction(remove({ state: wide }, [1, 1], 4, 5));
  assert.equal(narrowed.state.doc.textContent, "FruitPriceApple\x20\x20\x20");
});

test("a leading tab is refused, and a tab after text is not", () => {
  const session = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - Red\n:::\n");
  refused(session, insert(session, [1, 1], "\t"));
  assert.equal(commit(session, insert(session, [1, 1], "\t", 3)).source,
    "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - Red\t\n:::\n");
});

test("pasted text loses its indentation only at the start of a list-table cell", () => {
  const plugin = tableNavigationPlugin();
  const paste = (session, [row, column], offset, text) => {
    const at = cellStart(session.state.doc, row, column) + offset;
    const tr = session.state.tr;
    tr.setSelection(session.state.selection.constructor.near(tr.doc.resolve(at)));
    return plugin.props.transformPastedText(text, true, { state: session.state.apply(tr) });
  };
  const list = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - Red\n:::\n");
  assert.equal(paste(list, [1, 1], 0, " \t    Dark"), "Dark");
  assert.equal(paste(list, [1, 1], 3, "    wine"), "    wine");
  const pipe = open("| A | B |\n|---|---|\n| a | b |\n");
  assert.equal(paste(pipe, [1, 1], 0, "    x"), "    x");
});

test("other tables, projections, undo and composition are not filtered", () => {
  const pipe = open("| A | B |\n|---|---|\n| a |  |\n");
  assert.equal(commit(pipe, insert(pipe, [1, 1], "    ")).source, "| A | B |\n|---|---|\n| a |      |\n");
  const list = open("::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -\x20\n:::\n");
  for (const [key, value] of [["addToHistory", false], ["contextReconcile", true], ["history$", { redo: false }], ["composition", 1]]) {
    const tr = insert(list, [1, 1], "    ").setMeta(key, value);
    assert.equal(list.state.applyTransaction(tr).transactions.length, 1, key);
  }
});
