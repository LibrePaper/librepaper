import assert from "node:assert/strict";
import test from "node:test";
import { joinBackward } from "prosemirror-commands";
import { Schema } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import {
  applyProjectionUpdate, sameTextLayout, transactionChangesContextDefinition, transactionChangesLatexListStructure,
} from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror/latex-item-text.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { refreshOriginal } from "../../web/src/lib/prosemirror/native.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const list = body => `\\begin{itemize}\n${body}\n\\end{itemize}\n`;
const visible = doc => doc.textBetween(0, doc.content.size, "|", node => node.attrs.raw ?? node.attrs.value ?? "");

// The editor shows trailing horizontal whitespace as text in planner mode.
function exposeTrailing(node) {
  const blank = node.type === "paragraph" ? /^[ \t]+/.exec(node.attrs?.trailing || "")?.[0] : null;
  if (blank) {
    node.attrs.trailing = node.attrs.trailing.slice(blank.length);
    node.content = [...(node.content || []), { type: "text", text: blank }];
  }
  let changed = Boolean(blank);
  for (const child of node.content || []) if (exposeTrailing(child)) changed = true;
  if (changed) refreshOriginal(node);
  return changed;
}
// Like the editor's parse: the live document says which leading spaces are shown.
function fresh(source, live = null) {
  const json = parse(source, "latex");
  if (live) exposeCommittedItemSpaces(json, live);
  exposeTrailing(json);
  return schema.nodeFromJSON(json);
}
const open = source => ({ source, state: EditorState.create({ schema, doc: fresh(source) }) });

function at(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found == null && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle);
  });
  assert.notEqual(found, null, `missing ${needle}`);
  return found;
}

function caret(session, needle, offset = 0) {
  const { state } = session;
  session.state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state.doc, needle) + offset)));
}

// One editor dispatch: plan from a fresh map, then refresh the live document when asked.
// `aligned` is null when the live document keeps a paragraph that the source cannot hold.
function commit(session, transaction, expected, aligned = true) {
  const after = session.state.apply(transaction);
  const plan = planTransaction({
    before: session.state, after, source: session.source, format: "latex",
    map: createPositionMap(fresh(session.source, session.state.doc), session.source, "latex"), transactions: [transaction],
  });
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, expected);
  const next = fresh(expected, after.doc);
  session.source = expected;
  session.state = after;
  if (aligned) {
    assert.equal(visible(after.doc), visible(next));
    assert.equal(sameTextLayout(after.doc, next), true);
  }
  if (transactionChangesContextDefinition([transaction], "latex") || transactionChangesLatexListStructure([transaction], "latex")) {
    const head = after.selection.head;
    const refresh = applyProjectionUpdate(after.tr, next);
    if (aligned) refresh.setSelection(TextSelection.create(refresh.doc, head));
    session.state = after.apply(refresh);
  } else assert.notEqual(aligned, false, "a changed layout must refresh the live document");
}

function press(session, command, expected, aligned = true) {
  let transaction = null;
  assert.equal(command(session.state, tr => { transaction = tr; }), true);
  commit(session, transaction, expected, aligned);
}
const enter = (session, expected) => press(session, splitListItem(schema.nodes.list_item), expected);

function type(session, text, expected, aligned = true) {
  let typed = "";
  for (const character of text) {
    typed += character;
    commit(session, session.state.tr.insertText(character), expected(typed), aligned);
  }
}

const cases = [
  ["before a space", "\\item {}[1] First item text.", "item text.", 4, "\\item {}[1] First item\n\\item ", " text.", "Middle"],
  ["after a space", "\\item First item text.", "text.", 0, "\\item First item \n\\item ", "text.", "Middle "],
  ["inside a word", "\\item First", "st", 0, "\\item Fir\n\\item ", "st", "be"],
  ["at the end", "\\item First", "First", 5, "\\item First\n\\item ", "", "New"],
  ["at the start", "\\item First", "First", 0, "\\item \n\\item ", "First", "New "],
  ["before a space and math", "\\item a $x$ b", "a ", 1, "\\item a\n\\item ", " $x$ b", "So"],
  ["before math", "\\item a $x$ b", "a ", 2, "\\item a \n\\item ", "$x$ b", "So "],
  ["before a space and bold text", "\\item a \\textbf{b} c", "a ", 1, "\\item a\n\\item ", " \\textbf{b} c", "So"],
  ["in an item with a label", "\\item[L] a b", "a b", 1, "\\item[L] a\n\\item ", " b", "So"],
  ["before an item with a label", "\\item a b\n\\item[L] c", "a b", 1, "\\item a\n\\item ", " b\n\\item[L] c", "So"],
];

for (const [name, body, needle, offset, left, right, text] of cases) {
  test(`Enter ${name} keeps the caret editable`, () => {
    const session = open(list(body));
    caret(session, needle, offset);
    enter(session, list(left + right));
    type(session, text, typed => list(left + typed + right));
  });
}

test("a split leaves the markers and indentation of the other items exact", () => {
  const others = "\\item\n  c d\n\\item[L] e";
  const aligned = open(list(`\\item   a b\n${others}`));
  caret(aligned, "a b", 1);
  enter(aligned, list(`\\item   a\n\\item  b\n${others}`));
  type(aligned, "So", typed => list(`\\item   a\n\\item ${typed} b\n${others}`));

  const nested = inner => list(`  \\item Outer\n    \\begin{itemize}\n${inner}\n    \\end{itemize}\n  \\item Last`);
  const session = open(nested("      \\item a b\n      \\item c d"));
  caret(session, "a b", 1);
  enter(session, nested("      \\item a\n      \\item  b\n      \\item c d"));
  type(session, "So", typed => nested(`      \\item a\n      \\item ${typed} b\n      \\item c d`));
  caret(session, "c d", 1);
  enter(session, nested("      \\item a\n      \\item So b\n      \\item c\n      \\item  d"));
  type(session, "So", typed => nested(`      \\item a\n      \\item So b\n      \\item c\n      \\item ${typed} d`));
});

test("Enter twice leaves an empty item that accepts text on its own line", () => {
  const session = open(list("\\item First text.\n\\item Last"));
  caret(session, "First text.", 5);
  enter(session, list("\\item First\n\\item  text.\n\\item Last"));
  enter(session, list("\\item First\n\\item \n\\item  text.\n\\item Last"));
  type(session, "So", typed => list(`\\item First\n\\item \n\\item ${typed} text.\n\\item Last`));

  const last = open(list("\\item First"));
  caret(last, "First", 5);
  enter(last, list("\\item First\n\\item "));
  type(last, "So", typed => list(`\\item First\n\\item ${typed}`));
  enter(last, list("\\item First\n\\item So\n\\item "));
});

test("a space or a bracket typed at the new caret stays text", () => {
  const spaced = open(list("\\item First text."));
  caret(spaced, "First text.", 5);
  enter(spaced, list("\\item First\n\\item  text."));
  type(spaced, " So", typed => list(`\\item First\n\\item ${typed} text.`));

  const bracket = open(list("\\item First text."));
  caret(bracket, "First text.", 5);
  enter(bracket, list("\\item First\n\\item  text."));
  type(bracket, "[1]", typed => list(`\\item First\n\\item {}${typed} text.`));
});

test("Backspace after a split restores the source and stays editable", () => {
  for (const rest of ["", "\n\\item[L] Last"]) {
    const source = list(`\\item First text.${rest}`);
    const session = open(source);
    caret(session, "First text.", 5);
    enter(session, list(`\\item First\n\\item  text.${rest}`));
    press(session, joinBackward, source, false);
    assert.equal(visible(session.state.doc), visible(fresh(source)));
    caret(session, "First text.", 5);
    type(session, "ly", typed => list(`\\item First${typed} text.${rest}`));
  }
});

test("deleting the first word keeps the next space as text", () => {
  for (const [before, after] of [["\\item ", "\\item "], ["\\item   ", "\\item   "], ["\\item\n  ", "\\item\n  "]]) {
    const session = open(list(`${before}x rest`));
    const from = at(session.state.doc, "x rest");
    commit(session, session.state.tr.delete(from, from + 1), list(`${after} rest`));
    type(session, "So", typed => list(`${after}${typed} rest`));
  }
});

test("ordinary typing and existing spaces after the command stay exact", () => {
  for (const [marker, text] of [["\\item ", "word"], ["\\item  ", "word"], ["\\item   ", "word"], ["\\item\n  ", "word"], ["\\item {} ", "word"]]) {
    const source = list(`${marker}${text}\n\\item Other`);
    const session = open(source);
    assert.equal(visible(session.state.doc), `${text}|Other`, "alignment is not shown as text");
    assert.equal(serialize(session.state.doc.toJSON(), "latex"), source);
    caret(session, text);
    type(session, "So", typed => list(`${marker}${typed}${text}\n\\item Other`));
    caret(session, "Other", 5);
    type(session, "!", typed => list(`${marker}So${text}\n\\item Other${typed}`));
  }
});

test("two spaces after the command look the same when opened and after another edit", () => {
  const source = list("\\item  First\n\\item Other words");
  const session = open(source);
  assert.equal(visible(session.state.doc), "First|Other words");
  caret(session, "Other words", 5);
  enter(session, list("\\item  First\n\\item Other\n\\item  words"));
  assert.equal(visible(session.state.doc), "First|Other| words");
  type(session, "So", typed => list(`\\item  First\n\\item Other\n\\item ${typed} words`));
  assert.equal(visible(session.state.doc), "First|Other|So words");
});

test("a bracket typed after hidden alignment is guarded beside the bracket", () => {
  const session = open(list("\\item   First"));
  caret(session, "First");
  type(session, "[1]", typed => list(`\\item   {}${typed}First`));
});

test("labels stay with their items when another list resumes", () => {
  const document = items => `\\begin{enumerate}\n${items}\n\\end{enumerate}\n\nBetween.\n\n\\begin{enumerate}[resume]\n\\item Later\n\\end{enumerate}\n`;
  const session = open(document("\\item[A] a b\n\\item[B] c d"));
  caret(session, "a b", 1);
  enter(session, document("\\item[A] a\n\\item  b\n\\item[B] c d"));
  caret(session, "c d", 1);
  enter(session, document("\\item[A] a\n\\item  b\n\\item[B] c\n\\item  d"));
  type(session, "So", typed => document(`\\item[A] a\n\\item  b\n\\item[B] c\n\\item ${typed} d`));
  assert.equal(session.state.doc.lastChild.attrs.displayStart, 5);
});

test("a list whose labels no longer match its items is left alone", () => {
  const source = list("\\item[A] a\n\\item[B] b");
  const doc = parse(source, "latex");
  const [items] = doc.content;
  // Identical raw values hide the move, so only the label shows it.
  items.content[1].content[0].attrs.raw = "A";
  items.content[1].content[1].content[0].text = "c";
  assert.equal(serialize(doc, "latex"), source);
});

test("Enter in an indented second paragraph does not print its indentation", () => {
  const session = open(list("\\item One.\n\n  Two b"));
  caret(session, "Two b", 4);
  enter(session, list("\\item One.\n\n  Two \n\\item b"));
  type(session, "So ", typed => list(`\\item One.\n\n  Two \n\\item ${typed}b`));
});

// Deleting a paragraph's whole text refreshes the live document today, which drops the
// emptied paragraph. The parse before that refresh still pairs the list from both ends.
test("emptying the paragraph after the list keeps a split item editable", () => {
  const document = (intro, items, after) => `${intro}\n\n${list(items)}\n${after}\n\nLast.\n`;
  const session = open(document("Intro.", "\\item a b", "After."));
  caret(session, "a b", 1);
  enter(session, document("Intro.", "\\item a\n\\item  b", "After."));
  const from = at(session.state.doc, "After.");
  commit(session, session.state.tr.delete(from, from + 6), document("Intro.", "\\item a\n\\item  b", ""), null);
  assert.equal(visible(session.state.doc), "Intro.|a| b|Last.", "the refresh drops the emptied paragraph and keeps the space");

  caret(session, " b");
  type(session, "So", typed => document("Intro.", `\\item a\n\\item ${typed} b`, ""));
  caret(session, "Intro.", 5);
  type(session, "!", typed => document(`Intro${typed}.`, "\\item a\n\\item So b", ""));
});

test("emptying the paragraph before the list keeps a split item editable", () => {
  const document = (intro, before, second) => `${intro}\n\n${before}\n\n${list(`\\item a\n\\item ${second}`)}\nLast.\n`;
  const session = open(`Intro.\n\nBefore.\n\n${list("\\item a b")}\nLast.\n`);
  caret(session, "a b", 1);
  enter(session, document("Intro.", "Before.", " b"));
  const from = at(session.state.doc, "Before.");
  commit(session, session.state.tr.delete(from, from + 7), document("Intro.", "", " b"), null);
  assert.equal(visible(session.state.doc), "Intro.|a| b|Last.", "the refresh drops the emptied paragraph and keeps the space");

  // The refresh moved the list, so find the item's start in the live document.
  caret(session, " b");
  type(session, "So", typed => document("Intro.", "", `${typed} b`));
  caret(session, "Intro.", 5);
  type(session, "!", typed => document(`Intro${typed}.`, "", "So b"));
});

test("deleting the space after a split leaves the item, its list and other blocks editable", () => {
  const flat = (first, second, third) => list(`\\item ${first}\n\\item ${second}\n\\item ${third}`);
  const nested = (first, second, third) => list(`  \\item Outer\n    \\begin{itemize}\n      \\item ${first}\n      \\item ${second}\n      \\item ${third}\n    \\end{itemize}`);
  for (const items of [flat, nested]) {
    const document = (intro, ...texts) => `${intro}\n\n${items(...texts)}`;
    const session = open(document("Intro.", "a b", "Last", "End").replace(/\n *\\item End/, ""));
    caret(session, "a b", 1);
    enter(session, document("Intro.", "a", " b", "Last"));
    const { head } = session.state.selection;
    commit(session, session.state.tr.delete(head, head + 1), document("Intro.", "a", "b", "Last"));
    assert.equal(visible(session.state.doc).endsWith("a|b|Last"), true);
    type(session, "So ", typed => document("Intro.", "a", `${typed}b`, "Last"));
    caret(session, "Last");
    type(session, "At ", typed => document("Intro.", "a", "So b", `${typed}Last`));
    caret(session, "Intro.", 5);
    type(session, "!", typed => document(`Intro${typed}.`, "a", "So b", "At Last"));
  }
});

// Deleting a leading space alone refreshes the live list. Replacing it together with the
// next letter does not, so the list and the frame must not take it for the unedited source.
test("replacing the space after a split leaves a list and a frame editable", () => {
  for (const [open_, close] of [["", ""], ["\\begin{frame}{Results}\n", "\\end{frame}\n"], ["\\begin{frame}\n", "\\end{frame}\n"]]) {
    const document = (first, second) => `${open_}${list(second == null ? `\\item ${first}` : `\\item ${first}\n\\item ${second}`)}${close}`;
    const session = open(document("a b"));
    caret(session, "a b", 1);
    enter(session, document("a", " b"));
    const { head } = session.state.selection;
    commit(session, session.state.tr.insertText("b", head, head + 2), document("a", "b"));
    caret(session, "b");
    type(session, "So ", typed => document("a", `${typed}b`));
    caret(session, "a");
    type(session, "At ", typed => document(`${typed}a`, "So b"));
  }
});

test("deleting the space left at the end of the first item keeps the second editable", () => {
  const session = open(list("\\item a b"));
  caret(session, "a b", 2);
  enter(session, list("\\item a\x20\n\\item b"));
  const space = at(session.state.doc, "a ") + 1;
  commit(session, session.state.tr.delete(space, space + 1), list("\\item a\n\\item b"));
  caret(session, "b");
  type(session, "So ", typed => list(`\\item a\n\\item ${typed}b`));
});
