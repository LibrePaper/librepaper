import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { setBlockType } from "prosemirror-commands";
import { wrapInList, liftListItem } from "prosemirror-schema-list";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, fillsBlankList, keptPlace, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { splitItem } from "../../web/src/lib/prosemirror/latex-item-label.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { leaveListPlan } from "../../web/src/lib/prosemirror/leave-list.js";
import { blockCommand, dropEmptiedRows, emptyRowAt, paragraphKeys, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { visualVim } from "../../web/src/lib/prosemirror-shared/vim.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const wrap = {
  markdown: body => body,
  quarto: body => `---\ntitle: Paper\n---\n\n${body}`,
  latex: body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
  typst: body => body,
};
const latexList = environment => text => `\\begin{${environment}}\n\\item ${text}\n\\end{${environment}}`;
const marked = {
  bullet_list: { markdown: text => `- ${text}`, quarto: text => `- ${text}`, latex: latexList("itemize"), typst: text => `- ${text}` },
  ordered_list: { markdown: text => `1. ${text}`, quarto: text => `1. ${text}`, latex: latexList("enumerate"), typst: text => `+ ${text}` },
};
const each = (name, run) => {
  for (const type of Object.keys(marked)) {
    for (const format of Object.keys(wrap)) test(`${format} ${type}: ${name}`, () => run({ type, format, page: wrap[format], list: marked[type][format] }));
  }
};
const three = (second, first = "First", third = "Third") => `${first}\n\n${second}\n\n${third}`;

/** The editor's state and steps, in the order of dispatchTransaction in editor.js. Nothing here drags text, so splitPendingDrop is left out. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, committed: null, pending: [] });
    this.snapshots = createSnapshotCache({
      parse: value => this.toDoc(value),
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.keys = paragraphKeys({ format });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: [this.keys] });
    this.committed = this.state;
  }
  toDoc(value, live = value === this.source ? this.committed?.doc : null) {
    const json = parse(value, this.format);
    exposeBlankParagraphs(json, live);
    if (live && this.format === "latex") exposeCommittedItemSpaces(json, live);
    return schema.nodeFromJSON(json);
  }
  keepPending(state, applied = [], after = state) {
    if (!pendingBlankStays(this.pending, applied, state.doc, after.doc)) return;
    const { pos } = this.pending[0].getMeta("pendingParagraph"), { committed, pending } = this;
    Object.assign(this, { committed: state, pending: [] });
    this.snapshots.clear();
    if (blankParagraphAt(this.snapshots.get(this.source).map, pos + 1)) return;
    Object.assign(this, { committed, pending });
    this.snapshots.clear();
  }
  /** Take the list rows that the edits emptied out of the view, as part of the same edit. */
  dropEmptied(transactions) {
    const emptied = this.format === "typst" ? dropEmptiedRows(this.state, transactions) : null;
    if (!emptied) return { transactions, place: null };
    const dropped = this.state.applyTransaction(emptied.tr);
    this.state = dropped.state;
    return { transactions: [...transactions, ...dropped.transactions], place: emptied.place };
  }
  dispatch(transaction) {
    const before = this.state;
    const applied = before.applyTransaction(transaction);
    this.state = applied.state;
    if (!applied.transactions.some(tr => tr.docChanged)) {
      if (!this.pending.length) this.committed = this.state;
      return;
    }
    const emptied = this.dropEmptied(applied.transactions);
    this.keepPending(before, emptied.transactions, this.state);
    const withdrawn = withdrawPending(this.committed, this.pending, emptied.transactions, this.state);
    if (withdrawn) Object.assign(this, { pending: [], state: withdrawn.state });
    this.pending.push(...(withdrawn ?? emptied).transactions);
    if (transaction.getMeta("pendingParagraph")?.action === "create") return;
    const { source, format, committed, pending, state } = this;
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions: pending });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "no two changes start at the same offset");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions: pending });
    this.source = plan.source;
    this.committed = state;
    this.pending = [];
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(pending, format)) this.refresh(source, plan.changes, pending);
    const row = emptied.place && emptyRowAt(this.state, emptied.place);
    if (row) this.dispatch(row);
  }
  /** reconcileAfterCommit in editor.js. */
  refresh(oldSource, changes, transactions) {
    const { format, source, state } = this, { doc, map: nextMap } = this.snapshots.get(source), { selection } = state;
    const aligned = fillsBlankList(transactions) ? state.doc.content.size === doc.content.size
      : (format === "latex" || !selection.$head.parent.content.size) && sameTextLayout(state.doc, doc);
    const update = applyProjectionUpdate(state.tr, doc);
    if (!update.docChanged) return;
    const { map } = this.snapshots.get(oldSource), mapping = new Mapping();
    for (const transaction of transactions) mapping.appendMapping(transaction.mapping);
    const inverse = mapping.invert();
    const place = (pos, assoc) => {
      const kept = aligned ? pos : format === "typst" || format === "latex" ? keptPlace(state.doc, doc, pos, format) : null;
      if (kept != null) return kept;
      const old = map.toSource(inverse.map(pos, assoc), assoc), offset = Number.isInteger(old) ? mapSourceOffset(old, changes, assoc) : null;
      return offset == null ? null : nextMap.toVisual(offset, assoc) ?? (source[offset - 1] === "\\" ? nextMap.toVisual(offset - 1, assoc) : null);
    };
    const anchorAssoc = selection.empty ? 1 : selection.anchor <= selection.head ? -1 : 1;
    const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? 1 : -1;
    this.select(update, place(selection.anchor, anchorAssoc), place(selection.head, headAssoc), selection.from);
    this.state = state.apply(update.setMeta("addToHistory", false));
    this.committed = this.state;
  }
  select(transaction, anchor, head, from) {
    const { doc } = transaction;
    transaction.setSelection(anchor != null && head != null ? TextSelection.between(doc.resolve(anchor), doc.resolve(head))
      : Selection.near(doc.resolve(Math.min(from, doc.content.size))));
  }
  /** Undo, redo and remote edits replace the source. */
  setSource(next, stays = true) {
    this.keepPending(this.state);
    const { source, format, snapshots } = this, { selection } = this.committed;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    // The cache holds three sources. As in editor.js, the old map comes first, which can push the next source out.
    const { map: oldMap } = snapshots.get(source), snapshot = snapshots.get(next);
    const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    if (stays) assert.equal(Boolean(kept), true, "the blank list stays");
    const old = oldMap.toSource(selection.head, 1), { doc, map } = kept?.snapshot ?? snapshot;
    const caret = kept?.caret ?? (old == null ? null : map.toVisual(changes.mapPos(old, 1), 1));
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys] });
    const transaction = this.state.tr;
    this.select(transaction, caret, caret, selection.from);
    this.state = this.state.apply(transaction);
    this.committed = this.state;
    this.pending = [];
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => {
      if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
    });
    assert.notEqual(from, null, `missing ${text}`);
    return from;
  }
  caret(pos) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos))); }
  key(key) {
    const session = this;
    const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    return Boolean(this.keys.props.handleKeyDown.call(this.keys, view, { key }));
  }
  /** Enter in a list, as in editor.js. */
  enter() {
    const item = schema.nodes.list_item, { state, source, format } = this, { map } = this.snapshots.get(source);
    if (state.selection.$head.parent.content.size) return this.run(splitItem(item));
    let lifted = null;
    assert.equal(liftListItem(item)(state, tr => { lifted = tr; }), true);
    const inSource = !blankParagraphAt(map, state.selection.head);
    if (inSource) lifted.setMeta("pendingParagraph", { action: "create", format });
    const plan = inSource && !this.pending.length
      ? leaveListPlan({ state, lifted, source, format, map, parse: (value, live) => this.toDoc(value, live) }) : null;
    this.dispatch(plan?.removal ?? lifted);
    if (plan) assert.equal(this.source, plan.source);
    if (plan) this.dispatch(plan.wait(this.state));
  }
  /** Real Vim keys; what Vim leaves alone goes to the paragraph keys. */
  press(...keys) {
    const session = this, view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    this.vim ||= visualVim({});
    for (const key of keys) if (!this.vim.props.handleKeyDown.call(this.vim, view, { key, preventDefault() {} })) this.key(key);
  }
  run(command) { return command(this.state, tr => this.dispatch(tr)); }
  type(text, expected) {
    let typed = "";
    for (const character of text) {
      typed += character;
      this.dispatch(this.state.tr.insertText(character));
      assert.equal(this.source, expected(typed));
    }
  }
  typeAfter(text, inserted, expected) {
    this.caret(this.find(text) + text.length);
    this.type(inserted, expected);
  }
  /** The types around the caret, from the top. */
  get path() {
    const { $head } = this.state.selection;
    return Array.from({ length: $head.depth }, (_, depth) => $head.node(depth + 1).type.name).join(" ");
  }
}

function emptied(format, page) {
  const session = new Session(page(three("Second")), format), from = session.find("Second");
  session.caret(from);
  session.dispatch(session.state.tr.delete(from, from + "Second".length));
  return [session, (first = "First", third = "Third") => page(three("", first, third))];
}
function entered(format, page) {
  const session = new Session(page("First\n\nThird"), format);
  session.caret(session.find("First") + 5);
  session.key("Enter");
  return [session, (first = "First", third = "Third") => page(`${first}\n\n${third}`)];
}

each("a list made from a blank paragraph is written with its first character", ({ type, format, page, list }) => {
  for (const start of [emptied, entered]) {
    const [session, blank] = start(format, page);
    assert.equal(session.run(wrapInList(schema.nodes[type])), true);
    assert.equal(session.path, `${type} list_item paragraph`);
    assert.equal(session.source, blank(), "an empty list is not written");
    session.typeAfter("Third", "!", () => blank("First", "Third!"));
    session.caret(session.find("Third") - 4);
    assert.equal(session.path, `${type} list_item paragraph`);
    session.type(" ", () => blank("First", "Third!"));
    session.type("One", typed => page(three(list(typed), "First", "Third!")));
    session.typeAfter("First", "ab", typed => page(three(list("One"), `First${typed}`, "Third!")));
    session.typeAfter("One", "s", typed => page(three(list(`One${typed}`), "Firstab", "Third!")));
    session.typeAfter("Third!", "?", () => page(three(list("Ones"), "Firstab", "Third!?")));
  }
});

each("a blank list can become a paragraph again", ({ type, format, page }) => {
  for (const start of [emptied, entered]) {
    const [session, blank] = start(format, page);
    session.run(wrapInList(schema.nodes[type]));
    for (const key of ["Enter", "Backspace"]) assert.equal(session.key(key), false, `the list handles ${key}`);
    assert.equal(session.run(liftListItem(schema.nodes.list_item)), true);
    assert.equal(session.path, "paragraph");
    assert.equal(session.source, blank());
    session.type("New", typed => page(three(typed)));
    session.typeAfter("Third", "!", () => page(three("New", "First", "Third!")));
  }
});

each("text pasted into a blank list is escaped", ({ type, format, page, list }) => {
  const [session] = emptied(format, page);
  session.run(wrapInList(schema.nodes[type]));
  session.dispatch(session.state.tr.insertText(" a_b"));
  assert.equal(session.source, page(three(list("a\\_b"))));
  session.typeAfter("Third", "!", () => page(three(list("a\\_b"), "First", "Third!")));
});

each("undo of the first text and a remote edit keep the blank list", ({ type, format, page, list }) => {
  const [session, blank] = emptied(format, page);
  session.run(wrapInList(schema.nodes[type]));
  session.setSource(blank("Remote First"));
  assert.equal(session.path, `${type} list_item paragraph`);
  session.type("New", typed => page(three(list(typed), "Remote First")));
  session.setSource(blank("Remote First"));
  assert.equal(session.path, `${type} list_item paragraph`);
  session.type("Other", typed => page(three(list(typed), "Remote First")));
});

// How an item that starts with this text is written. One backslash keeps its start from being a marker.
const itemSource = {
  latex: text => text.replace(/[#_]/g, "\\$&").replace(/^\[/, "{}["),
  typst: text => text.replace(/[#_*[]/g, "\\$&").replace(/^[-+=]/, "\\$&").replace(/^1\./, "1\\."),
  markdown: text => text.replace(/[#_*[]/g, "\\$&").replace(/^[-+]/, "\\$&").replace(/^1\./, "1\\."),
};
itemSource.quarto = itemSource.markdown;

each("the first character gets one marker and stays text", ({ type, format, page, list }) => {
  const texts = ["O", "*a", "#a", "_a", "[a", "-a", "+a", "=a", "1.a", ...(format === "latex" ? [] : ["* x", "# x", "- x", "+ x", "= x", "1. x"])];
  for (const start of [emptied, entered]) for (const text of texts) {
    const [session] = start(format, page), native = itemSource[format];
    session.run(wrapInList(schema.nodes[type]));
    session.type(text, typed => page(three(list(native(typed)))));
    session.typeAfter("Third", "!", () => page(three(list(native(text)), "First", "Third!")));
    session.typeAfter("First", "?", () => page(three(list(native(text)), "First?", "Third!")));
  }
});

each("a marker pasted into a blank list is escaped once", ({ type, format, page, list }) => {
  for (const text of ["O", "- x", "+ x", "# x", "1. x", "[x"]) {
    const [session] = emptied(format, page), native = itemSource[format](text);
    session.run(wrapInList(schema.nodes[type]));
    session.dispatch(session.state.tr.insertText(text));
    assert.equal(session.source, page(three(list(native))));
    session.typeAfter("Third", "!", () => page(three(list(native), "First", "Third!")));
  }
});

// A list of one numbered item repeats its number for the next one, as `1.` and `1.` do in a list that has both.
const rowsOf = {
  bullet_list: { markdown: texts => texts.map(text => `- ${text}`).join("\n"), latex: latexRows("itemize"), typst: texts => texts.map(text => `- ${text}`).join("\n") },
  ordered_list: {
    markdown: texts => texts.map(text => `1. ${text}`).join("\n"), latex: latexRows("enumerate"), typst: texts => texts.map(text => `+ ${text}`).join("\n"),
  },
};
for (const formats of Object.values(rowsOf)) formats.quarto = formats.markdown;
function latexRows(environment) {
  return texts => `\\begin{${environment}}\n${texts.map(text => `\\item ${text}`).join("\n")}\n\\end{${environment}}`;
}

each("a list made from a blank paragraph takes more items and can be left", ({ type, format, page }) => {
  const rows = rowsOf[type][format];
  for (const start of [emptied, entered]) {
    const [session, blank] = start(format, page);
    session.run(wrapInList(schema.nodes[type]));
    session.type("One", typed => page(three(rows([typed]))));
    session.enter();
    session.type("Two", typed => page(three(rows(["One", typed]))));
    session.typeAfter("Third", "!", () => page(three(rows(["One", "Two"]), "First", "Third!")));
    session.typeAfter("One", "s", () => page(three(rows(["Ones", "Two"]), "First", "Third!")));
    session.caret(session.find("Two") + 3);
    session.enter();
    session.enter();
    assert.equal(session.source, page(three(rows(["Ones", "Two"]), "First", "Third!")), "the empty item leaves the source at once");
    assert.equal(session.path, "paragraph");
    // A LaTeX paragraph can start right after \end{...}, where Enter has always put it.
    const left = text => page(three(`${rows(["Ones", "Two"])}${format === "latex" ? "\n" : "\n\n"}${text}`, "First", "Third!"));
    session.type("New", left);
    session.typeAfter("First", "?", () => left("New").replace("First", "First?"));
    session.typeAfter("Two", "x", () => left("New").replace("First", "First?").replace("Two", "Twox"));
    session.setSource(blank(), false);
    session.typeAfter("Third", "!", () => blank("First", "Third!"));
  }
});

each("a blank list beside lists of its kind takes items", ({ type, format, page }) => {
  const rows = rowsOf[type][format];
  for (const [before, after] of [["a1", null], [null, "b1"], ["a1", "b1"]]) {
    const body = (texts, edge = "Edge", last = after) => page([...(before ? [rows([before])] : ["First"]), texts ? rows(texts) : "", ...(last ? [rows([last])] : []), edge].join("\n\n"));
    const session = new Session(body(["Second"]).replace(rows(["Second"]), "Second"), format), from = session.find("Second");
    session.caret(from);
    session.dispatch(session.state.tr.delete(from, from + "Second".length));
    assert.equal(session.source, body(null));
    session.typeAfter("Edge", "!", () => body(null, "Edge!"));
    session.caret(from);
    assert.equal(session.run(wrapInList(schema.nodes[type])), true);
    session.typeAfter("Edge!", "!", () => body(null, "Edge!!"));
    session.caret(from + 2);
    assert.equal(session.path, `${type} list_item paragraph`);
    session.type("One", typed => body([typed], "Edge!!"));
    session.typeAfter("Edge!!", "!", () => body(["One"], "Edge!!!"));
    session.caret(session.find("One") + 3);
    session.enter();
    session.type("Two", typed => body(["One", typed], "Edge!!!"));
    if (after) session.typeAfter("b1", "c", () => body(["One", "Two"], "Edge!!!", "b1c"));
    session.setSource(body(null), false);
    session.typeAfter("Edge", "?", () => body(null, "Edge?"));
  }
});

test("a blank paragraph between two Typst lists takes text", () => {
  const page = (text, last = "End") => ["- a1\n- a2", text, "- b1", last].join("\n\n");
  const session = new Session(page("Second"), "typst"), from = session.find("Second");
  session.caret(from);
  session.dispatch(session.state.tr.delete(from, from + "Second".length));
  session.typeAfter("End", "!", () => page("", "End!"));
  session.caret(from);
  session.type("New", typed => page(typed, "End!"));
});

// The source cannot hold the blank paragraph, and without it Typst reads both lists as one.
const readsAs = source => schema.nodeFromJSON(parse(source, "typst")).toString();
for (const [first, second, gap = "\n\n"] of [
  ["- a1", "+ b1"], ["+ a1", "- b1"], ["- a1", "- b1"], ["+ a1", "+ b1"], ["- a1", "+ b1", "\n"], ["- a1", "- b1", "\n"],
  ["- a1", "+ b1\n  - b2"], ["- a1\n  - a2", "+ b1"], ["- a1", "- b1\n  - b2"], ["+ a1", "+ b1\n  + b2"], ["- a1\n  - a2", "- b1\n  - b2"],
  ["+ a1", "2. b1"], ["- a1", "1. b1"], ["1. a1", "+ b1"],
]) {
  for (const [eol, end] of [["\n", "\n\nEnd"], ["\r\n", "\r\n\r\nEnd\r\n"], ["\n", ""], ["\n", "\n"]]) {
    const body = (text, a1 = "a1", b1 = "b1") =>
      [first.replace("a1", a1), text, second.replace("b1", b1)].join(gap).replaceAll("\n", eol) + end;
    const open = () => {
      const session = new Session(body("Second"), "typst"), from = session.find("Second");
      session.caret(from);
      session.dispatch(session.state.tr.delete(from, from + "Second".length));
      assert.equal(session.source, body(""));
      return [session, from];
    };
    /** The view is a fresh parse, the caret is in an item and its next text is saved there. */
    const followsParse = session => {
      const { source, state: { doc, selection: { $head } } } = session, text = $head.parent.textContent, at = $head.parentOffset;
      assert.equal(doc.toString(), readsAs(source));
      assert.match(text, /[ab][12]/);
      session.type("z", () => source.replace(text, `${text.slice(0, at)}z${text.slice(at)}`));
    };
    const name = JSON.stringify([first, second].join(`${gap}Text${gap}`).replaceAll("\n", eol) + end);

    test(`typst: the paragraph in ${name} can be emptied and filled`, () => {
      const [session, place] = open(), kinds = () => session.state.doc.content.content.map(node => node.type.name).join(), shape = kinds();
      const closed = value => value.replace("End", "End!");
      // One edit later, the cache still has the source as the view showed it, so undo brings the blank paragraph back.
      session.typeAfter("b1", "d", () => body("", "a1", "b1d"));
      assert.equal(kinds(), shape);
      session.setSource(body(""), false);
      assert.equal(kinds(), shape);
      session.typeAfter("a1", "c", () => body("", "a1c"));
      session.typeAfter("b1", "d", () => body("", "a1c", "b1d"));
      if (end.includes("End")) session.typeAfter("End", "!", () => closed(body("", "a1c", "b1d")));
      assert.equal(kinds(), shape);
      session.caret(place + 1);
      session.type("New", typed => (end.includes("End") ? closed : String)(body(typed, "a1c", "b1d")));
      assert.equal(session.state.doc.toString(), readsAs(session.source));

      // Four edits later it is gone, and the source is parsed again without a view to follow.
      const [later] = open();
      later.typeAfter("a1", "c", () => body("", "a1c"));
      later.typeAfter("b1", "d", () => body("", "a1c", "b1d"));
      later.typeAfter("a1c", "e", () => body("", "a1ce", "b1d"));
      later.typeAfter("b1d", "f", () => body("", "a1ce", "b1df"));
      later.setSource(body(""), false);
      followsParse(later);
      later.setSource(body("", "a1", "Remote b1"), false);
      assert.equal(later.state.doc.toString(), readsAs(later.source));
      later.typeAfter("a1", "c", () => body("", "a1c", "Remote b1"));
      later.typeAfter("Remote b1", "d", () => body("", "a1c", "Remote b1d"));
      if (end.includes("End")) later.typeAfter("End", "!", () => closed(body("", "a1c", "Remote b1d")));

      const [filled, blank] = open();
      filled.type("New", typed => body(typed));
      filled.typeAfter("b1", "d", () => body("New", "a1", "b1d"));
      filled.typeAfter("a1", "c", () => body("New", "a1c", "b1d"));
      assert.equal(filled.find("New"), blank + 1);
      assert.equal(filled.state.doc.toString(), readsAs(filled.source));
    });

    test(`typst: the lists in ${name} read as one when the blank paragraph goes`, () => {
      for (const key of ["Backspace", "Delete"]) {
        const [session] = open(), last = /a\d(?!.*a\d)/s.exec(first)[0];
        assert.equal(session.key(key), true);
        assert.equal(session.source, body(""));
        const { $head } = session.state.selection;
        assert.equal(`${$head.parent.textContent} ${$head.parentOffset}`, key === "Backspace" ? `${last} 2` : "b1 0");
        followsParse(session);
        session.typeAfter(key === "Backspace" ? "b1" : "a1", "c", () => key === "Backspace"
          ? body("", "a1", "b1c").replace(last, `${last}z`) : body("", "a1c", "zb1"));
      }
      // Undo of the new text, and a remote edit while the caret is in the blank paragraph.
      const [undone] = open();
      undone.type("New", typed => body(typed));
      undone.setSource(body(""), false);
      followsParse(undone);
      const [remote] = open();
      remote.setSource(body("", "Remote a1"), false);
      followsParse(remote);
    });
  }
}

// Y is the paragraph between two lists that goes. X is another blank paragraph, which stays.
for (const blocks of [
  ["Intro", "X", "- a1", "Y", "- b1", "End"], ["Intro", "- a1", "Y", "- b1", "X", "End"], ["Intro", "X", "- a1", "Y", "+ b1", "End"],
  ["Intro", "X", "- a1\n  - a2", "Y", "+ b1\n  - b2", "End"],
  ["- c1", "X", "+ d1", "Mid", "- a1", "Y", "- b1", "End"], ["- a1", "Y", "- b1", "Mid", "- c1", "X", "- d1", "End"],
  ["Intro", "- a1", "Y", "- b1", "X", "- c1", "End"], ["Intro", "- c1", "X", "- a1", "Y", "+ b1", "End"],
]) {
  const body = (x = "", y = "") => blocks.map(block => block === "X" ? x : block === "Y" ? y : block).join("\n\n");
  const last = blocks.some(block => block.includes("a2")) ? "a2" : "a1";
  const open = () => {
    const session = new Session(body("X", "Y"), "typst");
    for (const text of ["X", "Y"]) {
      const from = session.find(text);
      session.caret(from);
      session.dispatch(session.state.tr.delete(from, from + 1));
    }
    assert.equal(session.source, body());
    return session;
  };
  const caret = ({ state: { selection: { $head } } }) => `${$head.parent.textContent} ${$head.parentOffset}`;

  for (const [key, place, typed] of [["Backspace", `${last} 2`, [last, `${last}z`]], ["Delete", "b1 0", ["b1", "zb1"]]]) {
    test(`typst: ${key} in Y of ${JSON.stringify(blocks.join("\n\n"))} keeps the blank X and the caret`, () => {
      const join = () => {
        const session = open();
        assert.equal(session.key(key), true);
        assert.equal(session.source, body());
        assert.equal(caret(session), place);
        return session;
      };
      const session = join(), texts = [];
      session.state.doc.descendants(node => { if (node.isTextblock) texts.push(node.textContent); });
      const rows = blocks.filter(block => block !== "Y").flatMap(block => block === "X" ? [""] : block.split("\n").map(row => row.replace(/^ *[-+] /, "")));
      assert.equal(texts.join("|"), rows.join("|"));
      assert.equal(session.state.doc.childCount, blocks.length - 2, "only the two lists beside Y become one");
      session.type("z", () => body().replace(...typed));
      session.typeAfter("End", "!", () => body().replace(...typed).replace("End", "End!"));
      let blank = null;
      session.state.doc.forEach((node, pos) => { if (node.isTextblock && !node.content.size) blank = pos + 1; });
      session.caret(blank);
      session.type("New", text => body(text).replace(...typed).replace("End", "End!"));

      const undone = join();
      undone.type("z", () => body().replace(...typed));
      undone.setSource(body(), false);
      assert.equal(caret(undone), place);
      undone.type("z", () => body().replace(...typed));

      const remote = join(), next = body().replace("End", "Remote End");
      remote.setSource(next, false);
      assert.equal(remote.state.doc.toString(), readsAs(next));
      assert.equal(caret(remote), place);
      remote.type("z", () => next.replace(...typed));
    });
  }

  test(`typst: undo and a remote edit at Y of ${JSON.stringify(blocks.join("\n\n"))} are followed`, () => {
    for (const next of [body(), body().replace("End", "Remote End")]) {
      const session = open();
      if (next === body()) session.type("New", typed => body("", typed));
      session.setSource(next, false);
      assert.equal(session.state.doc.toString(), readsAs(next));
      const { $head } = session.state.selection, text = $head.parent.textContent, at = $head.parentOffset;
      assert.match(text, /^[ab]\d$/);
      session.type("z", () => next.replace(text, `${text.slice(0, at)}z${text.slice(at)}`));
    }
  });
}

test("typst: a list with other than plain items below an emptied paragraph takes text and rows", () => {
  for (const [list, last, row, next] of [["- a1\n  - a2", "a2", "\n  - ", "\n  - "], ["1. a1\n2. a2", "a2", "\n3. ", "\n4. "]]) for (const gap of ["\n\n", "\n"]) for (const eol of ["\n", "\r\n"]) {
    const body = (text, rows = list, end = "End") => `Intro\n\n${text}${gap}${rows}\n\n${end}`.replaceAll("\n", eol);
    const session = new Session(body("X"), "typst"), from = session.find("X");
    session.caret(from);
    session.dispatch(session.state.tr.delete(from, from + 1));
    assert.equal(session.source, body(""));
    session.typeAfter("a1", "c", () => body("", list.replace("a1", "a1c")));
    const rows = text => `${list.replace("a1", "a1c")}${row}${text}`;
    session.caret(session.find(last) + last.length);
    assert.equal(session.key("Enter"), true);
    session.type("New", typed => body("", rows(typed)));
    session.typeAfter("End", "!", () => body("", rows("New"), "End!"));
    session.caret(from);
    session.type("Text", typed => body(typed, rows("New"), "End!"));
    // The live list still has the blank lines that now belong to the text above it.
    session.caret(session.find("New") + 3);
    assert.equal(session.key("Enter"), true);
    session.type("Two", typed => body("Text", `${rows("New")}${next}${typed}`, "End!"));
    session.typeAfter("End!", "?", () => body("Text", `${rows("New")}${next}Two`, "End!?"));
    assert.equal(session.state.doc.toString(), readsAs(session.source));
  }
});

test("typst: an emptied list joins the list above it when the blank paragraph between them goes", () => {
  const body = (y, b1, a1 = "a1", end = "End") => `- ${a1}\n\n${y}\n\n+ ${b1}\n\n${end}`;
  for (const key of ["Backspace", "Delete"]) {
    const session = new Session(body("Y", "b1"), "typst");
    for (const text of ["b1", "Y"]) {
      const from = session.find(text);
      session.caret(from);
      session.dispatch(session.state.tr.delete(from, from + text.length));
    }
    // The space after the marker stays, so the item is still in the source.
    assert.equal(session.source, body("", ""));
    assert.equal(session.key(key), true);
    assert.equal(session.state.doc.toString(), readsAs(body("", "")));
    let item = null;
    session.state.doc.descendants((node, pos) => { if (node.isTextblock && !node.content.size) item = pos + 1; });
    session.caret(item);
    session.type("No", typed => body("", typed));
    session.typeAfter("End", "!", () => body("", "No", "a1", "End!"));
    session.typeAfter("a1", "c", () => body("", "No", "a1c", "End!"));
  }
});

test("an empty paragraph in a container does not become a list or a heading", () => {
  for (const [format, page] of [
    ["latex", (body, last = "After") => wrap.latex(`\\begin{theorem}\nA\n\n${body}\n\nC\n\\end{theorem}\n\n${last}`)],
    ["quarto", (body, last = "After") => `::: {.card}\nA\n\n${body}\n\nC\n:::\n\n${last}`],
  ]) {
    const session = new Session(page("Bee"), format), from = session.find("Bee");
    session.caret(from);
    session.dispatch(session.state.tr.delete(from, from + 3));
    for (const command of [wrapInList(schema.nodes.bullet_list), wrapInList(schema.nodes.ordered_list), setBlockType(schema.nodes.heading, { level: 2 })]) {
      assert.equal(session.run(blockCommand(command)), false);
    }
    assert.equal(session.source, page(""));
    session.typeAfter("After", "!", () => page("", "After!"));
    session.caret(from);
    session.type("New", typed => page(typed, "After!"));
  }
});

each("Vim d d and p work in a blank list", ({ type, format, page }) => {
  const session = new Session(page(three("X")), format);
  session.caret(session.find("X"));
  session.press("d", "d");
  const open = () => {
    session.caret(session.find("First"));
    session.press("A", "Enter", "Escape");
    session.caret(session.find("Third") - 2);
    assert.equal(session.run(wrapInList(schema.nodes[type])), true);
  };
  open();
  session.press("p");
  const list = text => page(three(rowsOf[type][format](["", text])));
  assert.equal(session.source, list("X"));
  session.typeAfter("X", "Y", () => list("XY"));
  session.typeAfter("Third", "!", () => list("XY").replace("Third", "Third!"));

  const emptyList = entered(format, page)[0];
  emptyList.run(wrapInList(schema.nodes[type]));
  emptyList.press("Escape", "d", "d");
  assert.equal(emptyList.path, "paragraph");
  assert.equal(emptyList.source, page("First\n\nThird"));
  emptyList.caret(emptyList.find("Third") - 2);
  emptyList.press("i");
  emptyList.type("New", typed => page(three(typed)));
});

each("a space typed first in a blank list that undo kept changes nothing", ({ type, format, page, list }) => {
  const [session, blank] = emptied(format, page);
  session.run(wrapInList(schema.nodes[type]));
  session.type("New", typed => page(three(list(typed))));
  session.setSource(blank());
  session.type(" ", () => blank());
  session.type("Other", typed => page(three(list(typed))));
});

for (const type of Object.keys(marked)) {
  const rows = rowsOf[type].typst;
  for (const [before, after] of [["a1", null], [null, "b1"], ["a1", "b1"]]) {
    test(`typst ${type}: a list emptied ${[before && "after", after && "before"].filter(Boolean).join(" and ")} a list of its kind keeps its item`, () => {
      const body = (text, edge = "Edge", mark = "") =>
        [before ? rows([before + mark]) : `First${mark}`, rows([text]), ...(after ? [rows([after])] : []), edge].join("\n\n");
      const session = new Session(body("Second").replace(rows(["Second"]), "Second"), "typst"), from = session.find("Second");
      session.caret(from);
      session.dispatch(session.state.tr.delete(from, from + "Second".length));
      assert.equal(session.run(wrapInList(schema.nodes[type])), true);
      session.type("x", typed => body(typed));
      const at = session.find("x");
      session.dispatch(session.state.tr.delete(at, at + 1));
      assert.equal(session.source, body(""));
      session.typeAfter("Edge", "!", () => body("", "Edge!"));
      session.typeAfter(before || "First", "?", () => body("", "Edge!", "?"));
      session.caret(at + 1);
      assert.equal(session.path, `${type} list_item paragraph`);
      session.type("New", typed => body(typed, "Edge!", "?"));
      session.setSource(body("", "Edge!", "?"), false);
      session.typeAfter("Edge!", "!", () => body("", "Edge!!", "?"));
    });
  }
}

for (const type of Object.keys(marked)) for (const format of ["markdown", "quarto", "typst"]) {
  test(`${format} ${type}: a list that loses its only text keeps its empty item`, () => {
    const page = wrap[format], list = marked[type][format], [session] = emptied(format, page);
    const lists = () => session.state.doc.content.content.filter(node => node.type.name === type).length;
    session.run(wrapInList(schema.nodes[type]));
    session.type("x", typed => page(three(list(typed))));
    const at = session.find("x");
    session.dispatch(session.state.tr.delete(at, at + 1));
    assert.equal(session.source, page(three(list(""))));
    session.typeAfter("Third", "!", () => page(three(list(""), "First", "Third!")));
    session.caret(at);
    session.type("New", typed => page(three(list(typed), "First", "Third!")));
    session.setSource(page(three(list(""), "First", "Third!")), false);
    assert.equal(lists(), 1);
    session.caret(at);
    session.setSource(page(three(list(""), "Other", "Third!")), false);
    assert.equal(lists(), 1, "a remote edit adds no second list");
    session.typeAfter("Third!", "?", () => page(three(list(""), "Other", "Third!?")));
    session.caret(at);
    session.type("Last", typed => page(three(list(typed), "Other", "Third!?")));
  });
}

for (const format of ["markdown", "quarto"]) {
  test(`${format}: an empty last item that the file already has takes text`, () => {
    for (const list of ["- ", "1. ", "- One\n- ", "1. One\n2. ", "- One\n- Two\n- ", "- One\n  - ", "1. One\n   - "]) {
      for (const rest of ["\n\nThird", ""]) {
        const page = text => wrap[format](`${list}${text}${rest}`), session = new Session(page(""), format);
        let empty = null;
        session.state.doc.descendants((node, pos, parent) => { if (parent.type.name === "list_item" && node.isTextblock && !node.content.size) empty = pos + 1; });
        assert.notEqual(empty, null, `${JSON.stringify(list)} has an empty item`);
        session.caret(empty);
        session.type("New", page);
      }
    }
  });
}

for (const format of ["markdown", "quarto"]) {
  test(`${format}: a last item before a line of spaces can be emptied and filled`, () => {
    for (const list of ["- One\n- ", "- ", "1. One\n2. ", "(1) One\n(2) ", "(1) ", "- One\n  - "]) {
      for (const rest of ["\n\nThird", "\n  \nThird", "\n\t\n  \nThird", "\n  "]) for (const newline of ["\n", "\r\n"]) {
        const page = (item, first = "First") => wrap[format](`${first}\n\n${list}${item}${rest}`.replaceAll("\n", newline));
        const session = new Session(page("Two"), format), from = session.find("Two");
        const intoEmptyItem = () => {
          let empty = null;
          session.state.doc.descendants((node, pos, parent) => { if (parent.type.name === "list_item" && node.isTextblock && !node.content.size) empty = pos + 1; });
          assert.notEqual(empty, null, `${JSON.stringify(session.source)} has an empty item`);
          session.caret(empty);
        };
        session.caret(from);
        session.dispatch(session.state.tr.delete(from, from + "Two".length));
        assert.equal(session.source, page(""));
        session.typeAfter("First", "!", () => page("", "First!"));
        if (rest.includes("Third")) {
          session.typeAfter("Third", "?", () => page("", "First!").replace("Third", "Third?"));
          session.setSource(page("", "First!"), false);
        }
        intoEmptyItem();
        session.type("New", typed => page(typed, "First!"));
        session.setSource(page("", "First!"), false);
        intoEmptyItem();
        session.type("Last", typed => page(typed, "First!"));
        session.setSource(page("Two"), false);
        session.typeAfter("Two", "x", () => page("Twox"));
      }
    }
  });

  test(`${format}: Enter in an empty last item before a line of spaces leaves the list`, () => {
    // The list, what stays of it, and what comes before the new text. Enter in a nested item moves it one level out.
    for (const [list, left, lead = "\n\n"] of [
      ["- One\n- ", "- One"], ["1. One\n2. ", "1. One"], ["(1) One\n(2) ", "(1) One"], ["- One\n  - Two\n- ", "- One\n  - Two"],
      ["- One\n- \n- ", "- One\n- "], ["- One  \n- ", "- One  "], ["- One\n  - ", "- One", "\n- "],
    ]) {
      for (const rest of ["\n\n", "\n  \n", "\n\t\n  \n"]) for (const newline of ["\n", "\r\n"]) {
        const write = body => wrap[format](body.replaceAll("\n", newline)), before = write(`${list}${rest}Third`);
        const page = (text, third = "Third") => write(`${left}${lead}${text}${rest}${third}`);
        const session = new Session(before, format);
        for (let round = 0; round < 2; round++) {
          let empty = null;
          session.state.doc.descendants((node, pos, parent) => { if (parent.type.name === "list_item" && node.isTextblock && !node.content.size) empty = pos + 1; });
          assert.notEqual(empty, null, `${JSON.stringify(before)} has an empty item`);
          session.caret(empty);
          session.enter();
          assert.equal(session.source, lead === "\n- " ? before : write(`${left}${rest}Third`));
          assert.equal(session.path, lead === "\n- " ? "bullet_list list_item paragraph" : "paragraph");
          session.type("xy", typed => page(typed));
          session.typeAfter("Third", "!?", typed => page("xy", `Third${typed}`));
          session.typeAfter("xy", "z", () => page("xyz", "Third!?"));
          session.setSource(before, false);
        }
      }
    }
  });

  test(`${format}: blank lines after an empty item do not take the next block`, () => {
    for (const [source, types] of [
      ["- One\n- \n  \n  more", "bullet_list,paragraph"], ["- One\n- \n  \n  - Two", "bullet_list,bullet_list"], ["(1) One\n(2) \n\t\nThird", "ordered_list,paragraph"],
    ]) {
      const { content } = parse(source, format);
      assert.equal(content.map(node => node.type).join(), types, source);
      assert.equal(content.map(node => node.attrs.raw).join(""), source);
    }
  });
}

test("a line of dashes below text still makes a heading", () => {
  for (const source of ["Title\n-", "Title\n---", "Title\n==="]) assert.equal(parse(source, "markdown").content[0].type, "heading", source);
});

test("a Typst marker without a space after it stays text", () => {
  const types = source => parse(source, "typst").content.map(node => node.type).join();
  assert.equal(types("First\n\n-\n\nThird"), "paragraph,paragraph,paragraph");
  assert.equal(types("First\n\n- \n\nThird"), "paragraph,bullet_list,paragraph");
  assert.equal(types("First\n\n+ "), "paragraph,ordered_list");
});

for (const format of ["markdown", "quarto"]) for (const outer of Object.keys(marked)) for (const inner of Object.keys(marked)) {
  test(`${format}: the ${inner} button nests an empty item of a ${outer}`, () => {
    const rows = rowsOf[outer][format], indent = outer === "ordered_list" ? "   " : "  ";
    const body = (text, third = "Third") => wrap[format](`${rows(["a"])}\n${indent}${marked[inner][format](text)}\n\n${third}`);
    const session = new Session(wrap[format](`${rows(["a"])}\n\nThird`), format);
    // "Paper" in the Quarto title also has an a, so start from the list.
    let end = null;
    session.state.doc.descendants((node, pos, parent) => { if (node.isText && node.text === "a" && parent.type.name === "paragraph") end = pos + 1; });
    session.caret(end);
    session.enter();
    const flat = session.source;
    assert.equal(flat, wrap[format](`${rows(["a", ""])}\n\nThird`));
    assert.equal(session.run(blockCommand(wrapInList(schema.nodes[inner]))), true);
    assert.equal(session.source, body(""));
    assert.equal(session.path, `${outer} list_item ${inner} list_item paragraph`);
    session.type("x", typed => body(typed));
    const at = session.find("x");
    session.dispatch(session.state.tr.delete(at, at + 1));
    assert.equal(session.source, body(""));
    session.typeAfter("Third", "!", () => body("", "Third!"));
    session.caret(at);
    session.type("New", typed => body(typed, "Third!"));
    session.setSource(flat, false);
    session.typeAfter("Third", "?", () => flat.replace("Third", "Third?"));
  });
}
