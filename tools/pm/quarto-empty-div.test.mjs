import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { baseKeymap, setBlockType } from "prosemirror-commands";
import { Schema } from "prosemirror-model";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, fillsBlankList, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { emptyDivDepth, placeEmptyDivs, touchesEmptyDiv } from "../../web/src/lib/prosemirror/empty-div.js";
import { splitItem } from "../../web/src/lib/prosemirror/latex-item-label.js";
import { blockCommand, paragraphKeys, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { visualVim } from "../../web/src/lib/prosemirror-shared/vim.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "quarto";
const docOf = source => schema.nodeFromJSON(parse(source, format));
/** Every node with its position and its text or native value. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
};

/** The spaces that the editor shows at the end of a paragraph or title. */
function exposeTrailing(node) {
  const blank = ["paragraph", "heading"].includes(node.type) ? /^[ \t]+/.exec(node.attrs?.trailing || "")?.[0] : null;
  if (blank) {
    node.attrs.trailing = node.attrs.trailing.slice(blank.length);
    node.content = [...(node.content || []), { type: "text", text: blank }];
  }
  for (const child of node.content || []) exposeTrailing(child);
  return node;
}

/** The editor's state and steps, in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit, setSource. No table here. */
class Session {
  constructor(source) {
    Object.assign(this, { source, committed: null, pending: [] });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format), live = value === this.source ? this.committed?.doc : null;
        exposeBlankParagraphs(json, live);
        if (live) placeEmptyDivs(json, live);
        return schema.nodeFromJSON(exposeTrailing(json));
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.keys = paragraphKeys({ format });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: [this.keys] });
    this.committed = this.state;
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
  dispatch(transaction) {
    const before = this.state, applied = before.applyTransaction(transaction);
    this.state = applied.state;
    if (!applied.transactions.some(tr => tr.docChanged)) {
      if (!this.pending.length) this.committed = this.state;
      return;
    }
    this.keepPending(before, applied.transactions, this.state);
    const withdrawn = withdrawPending(this.committed, this.pending, applied.transactions, this.state);
    if (withdrawn) Object.assign(this, { pending: [], state: withdrawn.state });
    this.pending.push(...(withdrawn ?? applied).transactions);
    if (transaction.getMeta("pendingParagraph")?.action === "create") return;
    const { source, committed, state, pending: transactions } = this;
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    this.dropped = Boolean(plan.reason) && transactions.length === applied.transactions.length && touchesEmptyDiv(transactions);
    if (this.dropped) {
      Object.assign(this, { state: committed, pending: [] });
      return;
    }
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "the host refuses two changes at one place");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    Object.assign(this, { plan, source: plan.source, committed: state, pending: [] });
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(transactions, format)) this.refresh(source, plan.changes, transactions);
  }
  refresh(sourceForMap, changes, transactions) {
    const { state } = this, { doc, map: nextMap } = this.snapshots.get(this.source), { selection } = state;
    const aligned = fillsBlankList(transactions) ? state.doc.content.size === doc.content.size
      : !selection.$head.parent.content.size && sameTextLayout(state.doc, doc);
    const transaction = applyProjectionUpdate(state.tr, doc);
    if (!transaction.docChanged) return;
    const { map } = this.snapshots.get(sourceForMap), mapping = new Mapping();
    for (const { mapping: own } of transactions) mapping.appendMapping(own);
    const offset = mapSourceOffset(map.toSource(mapping.invert().map(selection.head, 1), 1), changes, 1);
    const head = aligned ? selection.head : offset == null ? null : nextMap.toVisual(offset, 1);
    transaction.setSelection(head == null ? Selection.near(transaction.doc.resolve(Math.min(selection.from, transaction.doc.content.size)))
      : TextSelection.between(transaction.doc.resolve(head), transaction.doc.resolve(head)));
    this.state = state.apply(transaction.setMeta("addToHistory", false));
    this.committed = this.state;
  }
  /** Undo, redo and remote edits replace the source. */
  setSource(next) {
    this.keepPending(this.state);
    const { source, snapshots } = this, { selection } = this.pending.length ? this.committed : this.state;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const oldMap = snapshots.get(source).map, snapshot = snapshots.get(next);
    const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    const { doc, map } = kept?.snapshot ?? snapshot, offset = oldMap.toSource(selection.head, 1);
    const head = kept?.caret ?? (offset == null ? null : map.toVisual(changes.mapPos(offset, 1), 1));
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys], selection: Selection.near(doc.resolve(head ?? 0)) });
    this.committed = this.state;
    this.pending = [];
  }
  find(matches, offset = () => 0) {
    let found = null;
    this.state.doc.descendants((node, pos) => { if (found == null && matches(node)) found = pos + offset(node); });
    assert.notEqual(found, null);
    return found;
  }
  atom(value) { return this.find(node => node.type.name === "raw_inline" && node.attrs.value === value); }
  remove(value) {
    const pos = this.atom(value);
    this.dispatch(this.state.tr.delete(pos, pos + 1));
  }
  run(command) { return command(this.state, tr => this.dispatch(tr)); }
  /** A key as the paragraph keys take it, and then the keymap of editor.js. */
  key(key, event = {}) {
    const session = this;
    const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    if (this.keys.props.handleKeyDown.call(this.keys, view, { key, ...event })) return "paragraph keys";
    if (key !== "Enter") return this.run(baseKeymap[key]);
    const item = schema.nodes.list_item, { map } = this.snapshots.get(this.source);
    if (this.state.selection.$head.parent.content.size) return this.run(splitItem(item));
    return this.run((state, dispatch) => liftListItem(item)(state, tr => {
      if (!emptyDivDepth(tr.selection.$from) && !blankParagraphAt(map, state.selection.head)) tr.setMeta("pendingParagraph", { action: "create", format });
      dispatch(tr);
    }));
  }
  /** The text before and after the caret in its paragraph. */
  get around() {
    const { $head } = this.state.selection, { parent, parentOffset } = $head;
    return `${parent.textBetween(0, parentOffset)}|${parent.textBetween(parentOffset, parent.content.size)}`;
  }
  /** The caret position in the empty paragraph. */
  get blank() { return this.find(node => node.type.name === "paragraph" && !node.content.size, () => 1); }
  caret(pos) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos))); }
  type(text) { for (const character of text) this.dispatch(this.state.tr.insertText(character)); }
  typeAfter(text, inserted) {
    this.caret(this.find(node => node.isText && node.text.includes(text), node => node.text.indexOf(text) + text.length));
    this.type(inserted);
  }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected)), "the view has the positions of a fresh parse");
  }
}

const endings = [
  ["LF", value => value],
  ["CRLF", value => value.replaceAll("\n", "\r\n")],
  ["no final line end", value => value.replace(/\n$/, "")],
];
const INCLUDE = "{{< include _interactive.qmd >}}";
const OPEN = '::: {.content-visible when-format="html"}\n';
const page = (body, open = OPEN, close = ":::\n") => `Before stays.\n\n${open}${body}${close}\nAfter stays.\n`;

for (const [name, native] of endings) {
  test(`a conditional div stays editable after its include is deleted, ${name}`, () => {
    for (const [before, after] of [["\n", "\n\n"], ["", "\n"], ["\n", "\n"], ["", "\n\n"], ["\n\n", "\n"]]) {
      const source = body => native(page(before + body + after));
      const session = new Session(source(INCLUDE));
      session.remove(INCLUDE);
      session.check(source(""));
      session.typeAfter("Before stays", "!");
      session.typeAfter("After stays", "!");
      const edited = body => source(body).replaceAll(" stays", " stays!");
      session.check(edited(""));
      session.caret(session.blank);
      session.type("New");
      session.check(edited("New"));
      assert.equal(serialize(session.state.doc.toJSON(), format), session.source);
      session.typeAfter("New", "er");
      session.typeAfter("After stays!", "?");
      session.check(edited("Newer").replace("After stays!", "After stays!?"));

      const undone = new Session(source(INCLUDE));
      undone.remove(INCLUDE);
      undone.setSource(source(INCLUDE));
      undone.check(source(INCLUDE));
      undone.setSource(source(""));
      undone.check(source(""));
      undone.typeAfter("After stays", "!");
      undone.check(source("").replace("After stays", "After stays!"));
    }
  });
}

test("a conditional div that ends the file, and one inside a card", () => {
  for (const around of [
    body => `Before stays.\n\n${OPEN}\n${body}\n\n:::`,
    body => page(`\n::: {.content-hidden when-format="pdf"}\n\n${body}\n\n:::\n\n`, "::: {.card}\n"),
  ]) {
    const session = new Session(around(INCLUDE));
    session.remove(INCLUDE);
    session.check(around(""));
    session.typeAfter("Before stays", "!");
    session.caret(session.blank);
    session.type("New");
    session.check(around("New").replace("Before stays", "Before stays!"));
  }
});

test("a conditional div stays editable after its text is deleted", () => {
  const session = new Session(page("\nGone\n\n"));
  const from = session.find(node => node.isText && node.text === "Gone");
  session.dispatch(session.state.tr.delete(from, from + 4));
  session.check(page("\n\n\n"));
  session.typeAfter("After stays", "!");
  session.check(page("\n\n\n").replace("After stays", "After stays!"));
});

test("a space typed first in the emptied div keeps the positions", () => {
  const session = new Session(page(`\n${INCLUDE}\n\n`));
  session.remove(INCLUDE);
  const { blank } = session;
  session.caret(blank);
  session.type(" ");
  assert.equal(session.source, page("\n \n\n"));
  session.typeAfter("After stays", "!");
  assert.equal(session.source, page("\n \n\n").replace("After stays", "After stays!"));
  session.caret(blank + 1);
  session.type("x");
  session.typeAfter("After stays!", "?");
  assert.equal(session.source, page("\n x\n\n").replace("After stays", "After stays!?"));
});

test("a file with an empty conditional div is unchanged and takes text", () => {
  for (const [body, filled] of [["", "New\n"], ["\n", "New\n"], ["\n\n", "\nNew\n"], ["\n\n\n", "\nNew\n\n"], ["\n\n\n\n", "\n\nNew\n\n"]]) {
    for (const [, native] of endings) {
      const source = native(page(body));
      assert.equal(serialize(parse(source, format), format), source);
      const session = new Session(source);
      session.typeAfter("After stays", "!");
      session.check(source.replace("After stays", "After stays!"));
      session.caret(session.blank);
      session.type("New");
      session.check(native(page(filled)).replace("After stays", "After stays!"));
      assert.equal(serialize(session.state.doc.toJSON(), format), session.source);
    }
  }
  const spaced = page("  \n\t\n");
  assert.equal(serialize(parse(spaced, format), format), spaced);
});

test("other divs without content stay native source", () => {
  for (const opening of ["{.card}", '{.column width="4%"}', "{.columns}", "{#fig-a}", "{#thm-a}", "{layout-ncol=2}", "{.custom}"]) {
    const source = `::: ${opening}\n\n:::\n`, doc = docOf(source);
    assert.equal(doc.firstChild.type.name, "raw_block", opening);
    assert.equal(serialize(parse(source, format), format), source);
  }
  assert.equal(docOf(`${OPEN}\u00a0\n:::\n`).firstChild.type.name, "raw_block", "a no-break space is content");
});

const buttons = {
  bullet: blockCommand(wrapInList(schema.nodes.bullet_list)),
  ordered: blockCommand(wrapInList(schema.nodes.ordered_list)),
  heading: blockCommand(setBlockType(schema.nodes.heading, { level: 2, format })),
};
const markers = { bullet: "- ", ordered: "1. " };

test("the list and heading buttons leave an empty conditional div alone", () => {
  for (const command of Object.values(buttons)) {
    const session = new Session(page("\n\n\n"));
    session.caret(session.blank);
    assert.equal(session.run(command), false);
    session.type(" ");
    assert.equal(session.run(command), false, "a space is no text");
    assert.equal(session.source, page("\n \n\n"));
    session.type("x");
    assert.equal(session.source, page("\n x\n\n"));
    session.typeAfter("After stays", "!");
    assert.equal(session.source, page("\n x\n\n").replace("After stays", "After stays!"));
  }
});

for (const [name, marker] of Object.entries(markers)) {
  test(`a ${name} list in a filled conditional div takes items, undo and the button again`, () => {
    const session = new Session(page("\n\n\n"));
    session.caret(session.blank);
    for (const word of ["One", "Again"]) {
      session.type(word);
      session.check(page(`\n${word}\n\n`));
      assert.equal(session.around, `${word}|`);
      assert.equal(session.run(buttons[name]), true);
      session.check(page(`\n${marker}${word}\n\n`));
      session.type("s");
      session.key("Enter");
      session.check(page(`\n${marker}${word}s\n${marker}\n\n`));
      session.type("Two");
      session.check(page(`\n${marker}${word}s\n${marker}Two\n\n`));
      session.setSource(page("\n\n\n"));
      session.check(page("\n\n\n"));
      session.caret(session.blank);
      assert.equal(session.run(buttons[name]), false);
    }
    session.typeAfter("After stays", "!");
    session.check(page("\n\n\n").replace("After stays", "After stays!"));
  });

  test(`an empty ${name} item in a conditional div goes first, then the div`, () => {
    for (const key of ["Backspace", "Enter"]) {
      const session = new Session(page("\n\n\n"));
      session.caret(session.blank);
      session.type("x");
      session.run(buttons[name]);
      const { head } = session.state.selection;
      session.dispatch(session.state.tr.delete(head - 1, head));
      session.check(page(`\n${marker}\n\n`));
      assert.equal(session.key(key), true);
      session.check(page("\n\n\n"));
      assert.equal(session.state.selection.head, session.blank);
      session.key("Backspace");
      session.check("Before stays.\n\nAfter stays.\n");
      assert.equal(session.around, "Before stays.|");
    }
  });
}

test("Enter in a filled conditional div adds a paragraph", () => {
  const session = new Session(page("\n\n\n"));
  session.caret(session.blank);
  session.key("Enter");
  session.check(page("\n\n\n"));
  session.type("One");
  session.key("Enter");
  assert.equal(session.source, page("\nOne\n\n"));
  session.type("Two");
  session.check(page("\nOne\n\nTwo\n\n"));
});

const OTHER = '::: {.content-hidden when-format="pdf"}\n';
const empty = (open = OPEN) => `${open}\n\n\n:::\n`;
// [place, source, index of the div's paragraph among the empty ones, source without the div, caret after Backspace, caret after Delete]
const places = [
  ["between paragraphs", page("\n\n\n"), 0, "Before stays.\n\nAfter stays.\n", "Before stays.|", "|After stays."],
  ["at the start of the file", `${empty()}\nAfter stays.\n`, 0, "After stays.\n", "|After stays.", "|After stays."],
  ["at the end of the file", `Before stays.\n\n${empty()}`, 0, "Before stays.\n", "Before stays.|", "Before stays.|"],
  ["as the only block", empty(), 0, "", "|", "|"],
  ["after another empty div", `Before stays.\n\n${empty()}\n${empty(OTHER)}\nAfter stays.\n`, 1, page("\n\n\n"), "|", "|After stays."],
  ["before another empty div", `Before stays.\n\n${empty(OTHER)}\n${empty()}\nAfter stays.\n`, 0, page("\n\n\n"), "Before stays.|", "|"],
  ["after text in a card", page(`Inside stays.\n\n${empty()}`, "::: {.card}\n"), 0, page("Inside stays.\n\n", "::: {.card}\n"), "Inside stays.|", "|After stays."],
  ["alone in a card", page(`\n${empty()}\n`, "::: {.card}\n"), 0, page("\n", "::: {.card}\n"), "Before stays.|", "|After stays."],
];
for (const [place, source, index, without, backspace, remove] of places) {
  test(`Backspace and Delete remove an empty conditional div ${place}`, () => {
    for (const [, native] of endings) for (const [key, caret] of [["Backspace", backspace], ["Delete", remove]]) {
      const session = new Session(native(source));
      // At the end of the file, the text before the div gets a line end.
      const expected = /end of the file/.test(place) ? native(source).includes("\r\n") ? without.replaceAll("\n", "\r\n") : without : native(without);
      const blanks = [];
      session.state.doc.descendants((node, pos) => { if (node.type.name === "paragraph" && !node.content.size) blanks.push(pos + 1); });
      session.caret(blanks[index]);
      assert.equal(session.key(key), "paragraph keys");
      session.check(expected);
      assert.equal(session.around, caret);
      assert.equal(session.plan.changes.length, 1, "one change, which one undo takes back");
      session.type("X");
      assert.equal(session.state.doc.textContent.includes("X"), true);
      session.setSource(expected);
      session.setSource(native(source));
      if (!without) {
        // Undo also keeps the blank paragraph of the empty document.
        assert.equal(session.source, native(source));
        continue;
      }
      session.check(native(source));
      for (const text of ["Before stays", "Inside stays", "After stays"]) if (source.includes(text)) session.typeAfter(text, "!");
      session.check(native(source).replaceAll(" stays", " stays!"));
    }
  });
}

test("Backspace removes the div right after its include or text", () => {
  for (const text of [INCLUDE, "Gone"]) {
    const session = new Session(page(`\n${text}\n\n`));
    if (text === INCLUDE) session.remove(text);
    else {
      const from = session.find(node => node.isText && node.text === text);
      session.dispatch(session.state.tr.delete(from, from + text.length));
    }
    session.caret(session.blank);
    session.key("Backspace", { shiftKey: true });
    session.check("Before stays.\n\nAfter stays.\n");
  }
});

test("Backspace in the div after an Enter without text keeps that paragraph", () => {
  const session = new Session(page("\n\n\n")), { blank } = session;
  session.caret(session.find(node => node.isText, node => node.text.length));
  session.key("Enter");
  session.caret(blank + 2);
  session.key("Backspace");
  assert.equal(session.source, "Before stays.\n\nAfter stays.\n");
  assert.equal(session.around, "|");
  session.type("New");
  session.check("Before stays.\n\nNew\n\nAfter stays.\n");
});

test("a conditional div with text keeps its keys", () => {
  const source = page("\nText\n\n"), session = new Session(source), from = session.find(node => node.text === "Text");
  for (const [key, pos] of [["Backspace", from], ["Delete", from + 4]]) {
    session.caret(pos);
    const view = { state: session.state, dispatch: () => assert.fail("the paragraph keys leave it alone"), composing: false };
    assert.equal(session.keys.props.handleKeyDown.call(session.keys, view, { key }), false);
  }
});

const BEFORE = "Before stays.", AFTER = "After stays.";
/** Put the caret in the empty div, at the end of the text before it, or at the start of the text after it. */
function place(session, where) {
  session.caret(where === "inside" ? session.blank : session.find(node => node.text === where, node => where === AFTER ? 0 : node.text.length));
}
const removals = [["inside", "Backspace"], ["inside", "Delete"], [BEFORE, "Delete"], [AFTER, "Backspace"]];

test("a key does nothing when the empty div has a comment", () => {
  const TODO = "<!-- todo -->";
  for (const [where, key] of removals) for (const include of ["", INCLUDE]) {
    const session = new Session(page(`\n${TODO}\n\n${include}\n\n`)), kept = page(`\n${TODO}\n\n\n\n`);
    if (include) session.remove(INCLUDE);
    session.check(kept);
    place(session, where);
    const { around } = session;
    assert.equal(session.key(key), "paragraph keys");
    assert.equal(session.dropped, true);
    session.check(kept);
    assert.equal(session.around, around, "the caret stays");
    session.typeAfter("After stays", "!");
    session.check(kept.replace("After stays", "After stays!"));
  }
});

test("a comment beside the empty div stays when the div goes", () => {
  const session = new Session(`${BEFORE}\n\n<!-- one -->\n\n${empty()}\n<!-- two -->\n\n${AFTER}\n`);
  place(session, "inside");
  session.key("Backspace");
  session.check(`${BEFORE}\n\n<!-- one -->\n\n<!-- two -->\n\n${AFTER}\n`);
});

test("Delete before the empty div and Backspace after it remove the div", () => {
  for (const [, native] of endings) for (const [where, key] of removals.slice(2)) for (const event of [{}, { ctrlKey: true }]) {
    const source = native(page("\n\n\n")), session = new Session(source);
    place(session, where);
    assert.equal(session.key(key, event), "paragraph keys");
    session.check(native(`${BEFORE}\n\n${AFTER}\n`));
    assert.equal(session.around, where === AFTER ? `|${AFTER}` : `${BEFORE}|`);
    assert.equal(session.plan.changes.length, 1);
    session.setSource(source);
    session.check(source);
  }
  const card = body => page(`Inside stays.\n\n${body}`, "::: {.card}\n"), session = new Session(card(empty()));
  place(session, "Inside stays.");
  session.key("Delete");
  session.check(card(""));
  assert.equal(session.around, "Inside stays.|");
});

test("a selection that ends or starts in the empty div is not deleted or replaced", () => {
  const source = page("\n\n\n");
  for (const start of [true, false]) for (const edit of [
    session => session.key("Backspace"),
    session => session.key("Delete"),
    session => session.dispatch(session.state.tr.insertText("x")),
  ]) {
    const session = new Session(source), before = session.find(node => node.text === BEFORE) + 6, after = session.find(node => node.text === AFTER) + 5;
    const { blank } = session;
    session.dispatch(session.state.tr.setSelection(TextSelection.create(session.state.doc, start ? before : blank, start ? blank : after)));
    edit(session);
    assert.equal(session.dropped, true);
    session.check(source);
    session.typeAfter("After stays", "!");
    session.check(source.replace("After stays", "After stays!"));
  }
});

test("Vim d d leaves the empty div", () => {
  const source = page("\n\n\n"), session = new Session(source), vim = visualVim({});
  place(session, "inside");
  const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
  for (const key of ["d", "d"]) vim.props.handleKeyDown.call(vim, view, { key, preventDefault() {} });
  session.check(source);
  place(session, "inside");
  session.type("New");
  session.check(page("\nNew\n\n"));
});
