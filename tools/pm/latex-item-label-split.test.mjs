import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import {
  applyProjectionUpdate, sameTextLayout, transactionChangesContextDefinition,
} from "../../web/src/lib/prosemirror/context-reconcile.js";
import { splitItem } from "../../web/src/lib/prosemirror/latex-item-label.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
// The list item command that the editor's Enter key runs.
const enterKey = splitItem(schema.nodes.list_item);
const list = body => `\\begin{itemize}\n${body}\n\\end{itemize}\n\nAfter.\n`;
const visible = doc => doc.textBetween(0, doc.content.size, "|", node => node.attrs.raw ?? node.attrs.value ?? "");

// The editor shows trailing horizontal whitespace as text in planner mode.
function exposeTrailing(node) {
  const blank = node.type === "paragraph" ? /^[ \t]+/.exec(node.attrs?.trailing || "")?.[0] : null;
  if (blank) {
    node.attrs.trailing = node.attrs.trailing.slice(blank.length);
    node.content = [...(node.content || []), { type: "text", text: blank }];
  }
  for (const child of node.content || []) exposeTrailing(child);
  return node;
}
function fresh(source, live = null) {
  const json = parse(source, "latex");
  if (live) exposeCommittedItemSpaces(json, live);
  return schema.nodeFromJSON(exposeTrailing(json));
}
const open = source => ({ source, state: EditorState.create({ schema, doc: fresh(source) }) });

function caret(session, needle, offset = 0) {
  const { state } = session;
  let found = null;
  state.doc.descendants((node, pos) => {
    if (found == null && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle);
  });
  assert.notEqual(found, null, `missing ${needle}`);
  session.state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, found + offset)));
}

// One editor dispatch: plan from a fresh map, then refresh the live document when asked.
function commit(session, transaction, expected) {
  const after = session.state.apply(transaction);
  const plan = planTransaction({
    before: session.state, after, source: session.source, format: "latex",
    map: createPositionMap(fresh(session.source, session.state.doc), session.source, "latex"), transactions: [transaction],
  });
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, expected);
  assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "the app needs distinct splice starts");
  const next = fresh(expected, after.doc);
  assert.equal(visible(after.doc), visible(next));
  assert.equal(sameTextLayout(after.doc, next), true);
  session.source = expected;
  session.state = after;
  if (transactionChangesContextDefinition([transaction], "latex")) {
    const refresh = applyProjectionUpdate(after.tr, next);
    session.state = after.apply(refresh.setSelection(TextSelection.create(refresh.doc, after.selection.head)));
  }
}

function enter(session, expected) {
  let transaction = null;
  assert.equal(enterKey(session.state, tr => { transaction = tr; }), true);
  assert.notEqual(transaction, null, "Enter must split the label");
  commit(session, transaction, expected);
  return transaction;
}

function type(session, text, expected) {
  let typed = "";
  for (const character of text) {
    typed += character;
    commit(session, session.state.tr.insertText(character), expected(typed));
  }
}

// Name, items, caret text and offset, source before the new caret, source after it.
const cases = [
  ["in the middle", "\\item[Label] body", "bel", 0, "\\item[La]\x20\n\\item ", "bel body"],
  ["at the start", "\\item[Label] body", "Label", 0, "\\item[]\x20\n\\item ", "Label body"],
  ["at the end", "\\item[Label] body", "Label", 5, "\\item[Label]\x20\n\\item ", "body"],
  ["before an empty body", "\\item[Label]", "bel", 0, "\\item[La]\n\\item ", "bel"],
  ["at the end before an empty body", "\\item[Label]", "Label", 5, "\\item[Label]\n\\item ", ""],
  ["before a body on the next line", "\\item[Label]\n  body", "bel", 0, "\\item[La]\n\n\\item ", "bel body"],
  ["before aligned body text", "\\item[Label]   body", "bel", 0, "\\item[La]\x20\n\\item ", "bel body"],
  ["before a body with a bracket", "\\item[Label] [x] y", "bel", 0, "\\item[La]\x20\n\\item ", "bel [x] y"],
  ["at the end before a bracket", "\\item[Label] [x] y", "Label", 5, "\\item[Label]\x20\n\\item {}", "[x] y"],
  ["before math", "\\item[Label] $x$ b", "bel", 0, "\\item[La]\x20\n\\item ", "bel $x$ b"],
  ["before bold text", "\\item[Label] \\textbf{b} c", "bel", 0, "\\item[La]\x20\n\\item ", "bel \\textbf{b} c"],
  ["before a space in the label", "\\item[My label] body", "My label", 2, "\\item[My]\x20\n\\item ", " label body"],
  ["in a label that ends with a space", "\\item[Label ] body", "bel", 0, "\\item[La]\x20\n\\item ", "bel body"],
  ["after math in the label", "\\item[$x$ Label] body", "bel", 0, "\\item[$x$ La]\x20\n\\item ", "bel body"],
  ["after an escaped character", "\\item[50\\% Label] body", "bel", 0, "\\item[50\\% La]\x20\n\\item ", "bel body"],
  ["before a bracket in the label", "\\item[a[b]c] d", "[b]c", 0, "\\item[a]\x20\n\\item {}", "[b]c d"],
  ["before an item with its own label", "\\item[Label] body\n\\item[M] c", "bel", 0, "\\item[La]\x20\n\\item ", "bel body\n\\item[M] c"],
  ["before an item without a label", "\\item[Label] body\n\\item c", "bel", 0, "\\item[La]\x20\n\\item ", "bel body\n\\item c"],
  ["before an identical item", "\\item[Label] body\n\\item[Label] body", "bel", 0, "\\item[La]\x20\n\\item ", "bel body\n\\item[Label] body"],
  ["before a nested list", "\\item[Label]\n  \\begin{itemize}\n    \\item x\n  \\end{itemize}", "bel", 0,
    "\\item[La]\n\x20\x20\n\\item ", "bel\n  \\begin{itemize}\n    \\item x\n  \\end{itemize}"],
];

for (const [name, items, needle, offset, left, right] of cases) {
  test(`Enter ${name} keeps the label's tail apart from the body`, () => {
    const session = open(list(items));
    caret(session, needle, offset);
    enter(session, list(left + right));
    type(session, "So", typed => list(left + typed + right));
    caret(session, "After.", 5);
    type(session, "!", typed => list(`${left}So${right}`).replace("After.", `After${typed}.`));
  });
}

test("Enter inside bold label text keeps both halves bold", () => {
  const session = open(list("\\item[\\textbf{Label}] body"));
  caret(session, "bel");
  const split = "\\item[\\textbf{La}]\x20\n\\item \\textbf{bel} ";
  enter(session, list(`${split}body`));
  caret(session, "body", 4);
  type(session, "!", typed => list(`${split}body${typed}`));
});

test("Enter in a label works in resumed and nested lists", () => {
  const document = items => `\\begin{enumerate}\n${items}\n\\end{enumerate}\n\nBetween.\n\n\\begin{enumerate}[resume]\n\\item Later\n\\end{enumerate}\n`;
  const resumed = open(document("\\item[Label] body"));
  caret(resumed, "bel");
  enter(resumed, document("\\item[La]\x20\n\\item bel body"));
  type(resumed, "So", typed => document(`\\item[La]\x20\n\\item ${typed}bel body`));
  assert.equal(resumed.state.doc.lastChild.attrs.displayStart, 3);

  const nested = inner => list(`  \\item Outer\n    \\begin{itemize}\n${inner}\n    \\end{itemize}\n  \\item Last`);
  const session = open(nested("      \\item[Label] body"));
  caret(session, "bel");
  enter(session, nested("      \\item[La]\x20\n      \\item bel body"));
  type(session, "So", typed => nested(`      \\item[La]\x20\n      \\item ${typed}bel body`));
});

test("undoing the split restores the source", () => {
  for (const items of ["\\item[Label] body", "\\item[Label] body\n\\item[M] c", "\\item[Label]"]) {
    const source = list(items);
    const session = open(source);
    caret(session, "bel");
    const before = session.state.doc;
    let transaction = null;
    enterKey(session.state, tr => { transaction = tr; });
    const after = session.state.apply(transaction);
    const plan = planTransaction({
      before: session.state, after, source, format: "latex",
      map: createPositionMap(fresh(source), source, "latex"), transactions: [transaction],
    });
    assert.equal(plan.reason, undefined);
    commit(session, transaction, plan.source);
    commit(session, session.state.tr.step(transaction.steps[0].invert(before)), source);
    caret(session, "Label", 5);
    type(session, "s", typed => source.replace("Label", `Label${typed}`));
  }
});

test("Enter that would cut a group or move a hidden command changes nothing", () => {
  for (const [items, needle] of [["\\item[a[b]c] d", "b]c"], ["\\item[Label] \\noindent body", "bel"]]) {
    const session = open(list(items));
    caret(session, needle);
    let dispatched = false;
    assert.equal(enterKey(session.state, () => { dispatched = true; }), true);
    assert.equal(dispatched, false);
  }
});

function select(session, text) {
  caret(session, text);
  const { state } = session, from = state.selection.from;
  session.state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, from + text.length)));
}

test("Enter over half a group in a label changes nothing", () => {
  const session = open(list("\\item[a{b}c] d"));
  select(session, "{");
  let dispatched = false;
  assert.equal(enterKey(session.state, () => { dispatched = true; }), true);
  assert.equal(dispatched, false);
});

test("Enter over a whole group or beside an escaped brace splits the label", () => {
  const session = open(list("\\item[a{b}c] d"));
  select(session, "{b}");
  enter(session, list("\\item[a]\x20\n\\item c d"));
  type(session, "So", typed => list(`\\item[a]\x20\n\\item ${typed}c d`));

  for (const [label, left, right] of [["\\{ab", "\\{a", "b"], ["ab\\{", "a", "b\\{"]]) {
    const escaped = open(list(`\\item[${label}] d`));
    caret(escaped, "b");
    enter(escaped, list(`\\item[${left}]\x20\n\\item ${right} d`));
  }
});

test("Enter in an item body is the ordinary split", () => {
  for (const [items, needle] of [["\\item[L] a b", " b"], ["\\item a b", " b"], ["\\item[L] a b\n\\item[M] c", "a b"]]) {
    const session = open(list(items));
    caret(session, needle);
    const steps = [enterKey, splitListItem(schema.nodes.list_item)].map(command => {
      let transaction = null;
      assert.equal(command(session.state, tr => { transaction = tr; }), true);
      return JSON.stringify(transaction.steps.map(step => step.toJSON()));
    });
    assert.equal(steps[0], steps[1]);
  }
});
