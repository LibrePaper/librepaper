import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import { applyProjectionUpdate, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { latexSourceSnapshot } from "../../web/src/lib/prosemirror/latex-item-spaces.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const list = body => `\\begin{itemize}\n${body}\n\\end{itemize}\n`;
const page = (items, intro = "Intro.") => `${intro}\n\n${list(items)}`;
const visible = session => session.state.doc.textBetween(0, session.state.doc.content.size, "|", node => node.attrs.raw ?? node.attrs.value ?? "");

function exposeTrailing(node) {
  const blank = node.type === "paragraph" ? /^[ \t]+/.exec(node.attrs?.trailing || "")?.[0] : null;
  if (blank) {
    node.attrs.trailing = node.attrs.trailing.slice(blank.length);
    node.content = [...(node.content || []), { type: "text", text: blank }];
  }
  for (const child of node.content || []) exposeTrailing(child);
  return node;
}

// The editor's state: the committed source and view, and its cache of three snapshots.
function open(source) {
  const session = { source, state: null };
  session.snapshots = createSnapshotCache({
    parse: value => {
      const json = parse(value, "latex");
      if (session.state && value === session.source) exposeCommittedItemSpaces(json, session.state.doc);
      return schema.nodeFromJSON(exposeTrailing(json));
    },
    map: (doc, value) => createPositionMap(doc, value, "latex"),
  });
  session.state = EditorState.create({ schema, doc: session.snapshots.get(source).doc });
  return session;
}

function caret(session, needle, offset = 0) {
  let found = null;
  session.state.doc.descendants((node, pos) => {
    if (found == null && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle);
  });
  assert.notEqual(found, null, `missing ${needle}`);
  session.state = session.state.apply(session.state.tr.setSelection(TextSelection.create(session.state.doc, found + offset)));
}

function commit(session, transaction, expected) {
  const after = session.state.apply(transaction);
  const plan = planTransaction({
    before: session.state, after, source: session.source, format: "latex",
    map: session.snapshots.get(session.source).map, transactions: [transaction],
  });
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, expected);
  assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "each change starts elsewhere");
  session.source = plan.source;
  session.state = after;
  if (!transactionChangesContextDefinition([transaction], "latex")) return;
  const next = session.snapshots.get(plan.source).doc;
  assert.equal(sameTextLayout(after.doc, next), true);
  const refresh = applyProjectionUpdate(after.tr, next);
  session.state = after.apply(refresh.setSelection(TextSelection.create(refresh.doc, after.selection.head)));
}

function enter(session, expected) {
  let transaction = null;
  assert.equal(splitListItem(schema.nodes.list_item)(session.state, tr => { transaction = tr; }), true);
  commit(session, transaction, expected);
}

function type(session, text, expected) {
  let typed = "";
  for (const character of text) {
    typed += character;
    commit(session, session.state.tr.insertText(character), expected(typed));
  }
}

// Undo, redo and remote edits all replace the source, as the editor's setSource does.
function replace(session, next, withChanges = true) {
  const changes = ChangeSet.of(sourceChangeBetween(session.source, next).map(({ from, to, insert }) => ({ from, to, insert })), session.source.length);
  const oldMap = session.snapshots.get(session.source).map;
  const head = changes.mapPos(oldMap.toSource(session.state.selection.head, 1), 1);
  const { doc, map } = latexSourceSnapshot(session.snapshots, session.source, next, withChanges ? changes : null);
  session.source = next;
  session.state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, map.toVisual(head, 1)) });
  const cached = session.snapshots.get(next);
  assert.ok(cached.doc.eq(doc) && cached.map === map, "the map belongs to the live document");
  for (const [index, block] of map.blocks.entries()) assert.ok(block.node.eq(doc.child(index)));
}

const before = page("\\item First item text.\n\\item Last");
const split = page("\\item First item\n\\item  text.\n\\item Last");
const filled = word => page(`\\item First item\n\\item ${word} text.\n\\item Last`);

function splitSession() {
  const session = open(before);
  caret(session, "First item text.", 10);
  enter(session, split);
  return session;
}

function assertAtSpace(session) {
  const { $head } = session.state.selection;
  assert.equal($head.parent.textContent, " text.");
  assert.equal($head.parentOffset, 0, "the caret is before the space");
}

for (const withChanges of [true, false]) {
  test(`retyping after undo keeps the space ${withChanges ? "with" : "without"} a change set`, () => {
    const session = splitSession();
    type(session, "Middle", filled);
    replace(session, split, withChanges);
    assert.equal(visible(session), "Intro.|First item| text.|Last");
    assertAtSpace(session);
    type(session, "Other", filled);
  });
}

test("several undo and redo steps keep the space", () => {
  const session = splitSession();
  type(session, "Middle", filled);
  for (const source of [filled("Mid"), split, before, split]) replace(session, source);
  assertAtSpace(session);
  replace(session, filled("Mid"));
  replace(session, filled("Middle"));
  replace(session, split);
  assertAtSpace(session);
  type(session, "Other", filled);
});

test("a remote change after Enter keeps the space", () => {
  const items = "\\item First item\n\\item  text.\n\\item Last";
  for (const next of [page(items, "Remote intro."), page(items.replace("First", "Very first")), page(items.replace("Last", "Last one\n\\item New"))]) {
    const session = splitSession();
    replace(session, next);
    assertAtSpace(session);
    type(session, "Other", typed => next.replace("\\item  text.", `\\item ${typed} text.`));
  }
});

test("undo of a deleted leading space shows it again", () => {
  const session = splitSession();
  const { head } = session.state.selection;
  commit(session, session.state.tr.delete(head, head + 1), page("\\item First item\n\\item text.\n\\item Last"));
  replace(session, split);
  assert.equal(visible(session), "Intro.|First item| text.|Last");
  caret(session, " text.");
  type(session, "Other", filled);
});

test("a deleted first word keeps its space in labelled items and before math", () => {
  for (const [marker, rest] of [["\\item[L] ", " rest"], ["\\item ", " $x$ rest"]]) {
    const source = word => page(`${marker}${word}${rest}`);
    const session = open(source("word"));
    caret(session, "word");
    const { head } = session.state.selection;
    commit(session, session.state.tr.delete(head, head + 4), source(""));
    type(session, "Middle", source);
    replace(session, source(""));
    const { $head } = session.state.selection;
    assert.equal($head.parent.textContent.startsWith(" "), true);
    assert.equal($head.parentOffset, 0);
    type(session, "Other", source);
  }
});

test("alignment in an opened file stays hidden", () => {
  const items = word => `\\item   ${word}First\n\\item  Second\n\\item\n    Third`;
  const session = open(page(items("")));
  replace(session, page(items(""), "Remote intro."));
  assert.equal(visible(session), "Remote intro.|First|Second|Third");
  caret(session, "First");
  type(session, "New", typed => page(items(typed), "Remote intro."));
  replace(session, page(items(""), "Remote intro."));
  assert.equal(visible(session), "Remote intro.|First|Second|Third");
  replace(session, page(`${items("")}\n\\item   Fourth`, "Remote intro."));
  assert.equal(visible(session), "Remote intro.|First|Second|Third|Fourth");
  replace(session, page(`${items("")}\n\\item   Fourth`.replace("    Third", "      Third"), "Remote intro."));
  assert.equal(visible(session), "Remote intro.|First|Second|Third|Fourth");
});

test("replacing the space shown by undo leaves a frame editable", () => {
  for (const title of ["{Results}", ""]) {
    const frame = (...items) => `\\begin{frame}${title}\n${list(items.map(item => `\\item ${item}`).join("\n"))}\\end{frame}\n`;
    const session = open(frame("a b"));
    caret(session, "a b", 1);
    enter(session, frame("a", " b"));
    type(session, "Middle", typed => frame("a", `${typed} b`));
    replace(session, frame("a", " b"));
    const { head } = session.state.selection;
    commit(session, session.state.tr.insertText("b", head, head + 2), frame("a", "b"));
    caret(session, "b");
    type(session, "So ", typed => frame("a", `${typed}b`));
  }
});
