import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { liftListItem } from "prosemirror-schema-list";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { latexSourceSnapshot } from "../../web/src/lib/prosemirror/latex-item-spaces.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { leaveListPlan } from "../../web/src/lib/prosemirror/leave-list.js";
import { paragraphKeys, resumePending, splitPendingDrop, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

/** The editor's state and steps, in the order of editor.js: toDoc, dispatchTransaction, finishComposition, setSource. */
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
    if (live) exposeCommittedTableSpaces(json, live);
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
  dispatch(transaction) {
    const before = this.state;
    const moved = splitPendingDrop(this.pending, transaction);
    if (moved) {
      for (const step of moved) this.dispatch(this.state.tr.step(step));
      return;
    }
    const applied = before.applyTransaction(transaction);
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
    this.commit(this.pending);
  }
  commit(transactions) {
    const { source, format, committed, state } = this;
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    const starts = plan.changes.map(change => change.from);
    assert.equal(new Set(starts).size, starts.length, "the host refuses two changes at one place");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    this.source = plan.source;
    this.committed = state;
    this.pending = [];
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(transactions, format)) this.refresh();
  }
  refresh() {
    const { doc } = this.snapshots.get(this.source), { anchor, head } = this.state.selection;
    assert.equal(sameTextLayout(this.state.doc, doc), true, "the refresh keeps every paragraph");
    const transaction = applyProjectionUpdate(this.state.tr, doc);
    this.state = this.state.apply(transaction.setSelection(TextSelection.create(transaction.doc, anchor, head)));
    this.committed = this.state;
  }
  /** Text from an input method: the editor plans it once, when the composition ends. */
  compose(text, { cancelled = false, remote = null } = {}) {
    this.keepPending(this.state);
    assert.equal(this.pending.length <= 1, true, "at most one Enter waits for its text");
    let transactions = [];
    const update = transaction => {
      const applied = this.state.applyTransaction(transaction);
      this.state = applied.state;
      transactions.push(...applied.transactions);
    };
    update(this.state.tr.insertText(text));
    const { head } = this.state.selection;
    if (cancelled) update(this.state.tr.delete(head - text.length, head));
    if (this.pending.length) {
      if (sameTextLayout(this.state.doc, this.pending[0].doc)) {
        if (remote != null) this.setSource(remote);
        else this.dispatch(resumePending(this.pending[0], this.state.tr));
        return;
      }
      const withdrawn = withdrawPending(this.committed, this.pending, transactions, this.state);
      transactions = withdrawn?.transactions ?? [...this.pending, ...transactions];
      this.pending = [];
      if (withdrawn) this.state = withdrawn.state;
    }
    this.commit(transactions);
    if (remote != null) this.setSource(remote);
  }
  /** Undo, redo and remote edits replace the source. */
  setSource(next) {
    this.keepPending(this.state);
    const { source, format, snapshots } = this, { selection } = this.pending.length ? this.committed : this.state;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const oldMap = snapshots.get(source).map;
    const snapshot = format === "latex" ? latexSourceSnapshot(snapshots, source, next, changes) : snapshots.get(next);
    const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    const { doc, map } = kept?.snapshot ?? snapshot, offset = oldMap.toSource(selection.head, 1);
    const head = kept?.caret ?? (offset == null ? null : map.toVisual(changes.mapPos(offset, 1), 1));
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys], selection: Selection.near(doc.resolve(head ?? 0)) });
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
  /** A click: it moves the caret and changes nothing else. */
  caret(pos) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos))); }
  key(key) {
    const session = this;
    const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    return this.keys.props.handleKeyDown.call(this.keys, view, { key });
  }
  enter(text, atStart = false) {
    this.caret(this.find(text) + (atStart ? 0 : text.length));
    const { source } = this;
    assert.equal(this.key("Enter"), true);
    assert.equal(this.source, source, "an empty paragraph alone changes nothing");
  }
  type(text, expected) {
    let typed = "";
    for (const character of text) {
      typed += character;
      this.dispatch(this.state.tr.insertText(character));
      if (expected) assert.equal(this.source, expected(typed));
    }
  }
  typeAfter(text, inserted, expected) {
    this.caret(this.find(text) + text.length);
    this.type(inserted, expected);
  }
  /** The caret positions of the empty paragraphs. */
  get blanks() {
    const positions = [];
    this.state.doc.descendants((node, pos) => { if (node.type.name === "paragraph" && !node.content.size) positions.push(pos + 1); });
    return positions;
  }
  get fresh() { return sameTextLayout(this.state.doc, schema.nodeFromJSON(parse(this.source, this.format))); }
}

// [name, format, opening, line prefix, closing, whether the source has a place for an empty paragraph]
const containers = [
  ["theorem", "latex", "\\begin{theorem}\n", "  ", "\n\\end{theorem}\n", true],
  ["quote", "latex", "\\begin{quote}\n", "", "\n\\end{quote}\n", false],
  ["quote in theorem", "latex", "\\begin{theorem}\n\\begin{quote}\n", "", "\n\\end{quote}\n\\end{theorem}\n", false],
  ["block", "typst", "#block[\n", "  ", "\n]\n", true],
  ["align", "typst", "#align(center)[\n", "", "\n]\n", true],
  ["align in block", "typst", "#block[\n  #align(center)[\n", "    ", "\n  ]\n]\n", true],
  ["div", "markdown", "::: {.note}\n", "", "\n:::\n", true],
  ["blockquote", "markdown", "", "> ", "\n", false],
  ["nested blockquote", "markdown", "> Outer.\n>\n", "> > ", "\n", false],
  ["card", "quarto", "::: {.card}\n", "", "\n:::\n", true],
  ["callout", "quarto", "::: {.callout-note title=\"Note\"}\n", "", "\n:::\n", true],
  ["blockquote", "quarto", "", "> ", "\n", false],
];
const build = ([, , open, prefix, close], paragraphs) =>
  `Before stays.\n\n${open}${paragraphs.map(text => prefix + text).join(`\n${prefix.trimEnd()}\n`)}${close}\nAfter stays.\n`;

for (const container of containers) {
  const [name, format, , , , holds] = container;
  const source = (...paragraphs) => build(container, paragraphs);
  const start = () => new Session(source("Alpha", "Omega"), format);

  for (const [place, text, atStart, stays, filled] of [
    ["after the first paragraph", "Alpha", false, holds, typed => ["Alpha!", typed, "Omega?"]],
    ["before a later paragraph", "Omega", true, holds, typed => ["Alpha!", typed, "Omega?"]],
    ["after the last paragraph", "Omega", false, holds, typed => ["Alpha!", "Omega?", typed]],
    ["before the first paragraph", "Alpha", true, false, typed => [typed, "Alpha!", "Omega?"]],
  ]) {
    test(`${format} ${name}: edits elsewhere are saved when Enter ${place} gets no text`, () => {
      const session = start();
      session.enter(text, atStart);
      assert.equal(session.blanks.length, 1);
      session.typeAfter("After stays.", "ab", typed => source("Alpha", "Omega").replace("After stays.", `After stays.${typed}`));
      assert.equal(session.blanks.length, stays ? 1 : 0);
      if (!stays) assert.equal(session.fresh, true, "the view shows the source again");
      const page = (...paragraphs) => source(...paragraphs).replace("After stays.", "After stays.ab");
      session.typeAfter("Alpha", "!", () => page("Alpha!", "Omega"));
      session.typeAfter("Omega", "?", () => page("Alpha!", "Omega?"));
      session.typeAfter("Before stays", "!", () => page("Alpha!", "Omega?").replace("Before stays", "Before stays!"));
      // Go back to the paragraph that stayed, or open a new one at the same place.
      if (stays) session.caret(session.blanks[0]);
      else session.enter(text === "Alpha" ? "Alpha!" : "Omega?", atStart);
      session.type("New", typed => page(...filled(typed)).replace("Before stays", "Before stays!"));
      assert.equal(session.blanks.length, 0);
      assert.equal(session.fresh, true);
    });
  }

  test(`${format} ${name}: an edit beside the untouched paragraph is saved`, () => {
    for (const [text, inserted] of [["Alpha", "!"], ["Omega", "?"]]) {
      const session = start();
      session.enter("Alpha");
      session.typeAfter(text, inserted, () => source("Alpha", "Omega").replace(text, text + inserted));
      assert.equal(session.state.selection.head, session.find(text) + text.length + 1, "the caret follows the text");
      assert.equal(session.blanks.length, holds ? 1 : 0);
    }
  });

  test(`${format} ${name}: Backspace and a second Enter in the empty paragraph`, () => {
    const cancelled = start();
    cancelled.enter("Alpha");
    assert.equal(cancelled.key("Backspace"), true);
    assert.equal(cancelled.blanks.length, 0);
    cancelled.typeAfter("Omega", "!", () => source("Alpha", "Omega!"));
    if (!holds) return;

    const session = start();
    session.enter("Alpha");
    session.typeAfter("Omega", "!", () => source("Alpha", "Omega!"));
    session.caret(session.blanks[0]);
    assert.equal(session.key("Enter"), true);
    assert.equal(session.blanks.length, 1, "Enter adds nothing there");
    assert.equal(session.key("Backspace"), true);
    assert.equal(session.source, source("Alpha", "Omega!"));
    assert.equal(session.blanks.length, 0);
    session.typeAfter("Omega!", "?", () => source("Alpha", "Omega!?"));
    session.typeAfter("Alpha", "!", () => source("Alpha!", "Omega!?"));
  });

  test(`${format} ${name}: Enter in two places`, () => {
    const session = start();
    session.enter("Alpha");
    session.enter("Omega");
    assert.equal(session.blanks.length, holds ? 2 : 1);
    assert.equal(session.state.selection.head, session.blanks.at(-1), "the caret is in the new paragraph");
    session.type("New", typed => source("Alpha", "Omega", typed));
    assert.equal(session.blanks.length, holds ? 1 : 0);

    const elsewhere = start();
    elsewhere.enter("Alpha");
    elsewhere.enter("Omega");
    elsewhere.typeAfter("Before stays", "!", () => source("Alpha", "Omega").replace("Before stays", "Before stays!"));
    elsewhere.typeAfter("Omega", "!", () => source("Alpha", "Omega!").replace("Before stays", "Before stays!"));
  });

  test(`${format} ${name}: undo and a remote edit leave the document editable`, () => {
    const remote = start();
    remote.enter("Alpha");
    remote.setSource(source("Alpha", "Omega").replace("Before", "Remote"));
    remote.typeAfter("Omega", "!", () => source("Alpha", "Omega!").replace("Before", "Remote"));

    const undone = start();
    undone.enter("Alpha");
    undone.typeAfter("Omega", "!", () => source("Alpha", "Omega!"));
    undone.setSource(source("Alpha", "Omega"));
    undone.typeAfter("Alpha", "?", () => source("Alpha?", "Omega"));
    undone.typeAfter("Omega", "?", () => source("Alpha?", "Omega?"));
  });

  test(`${format} ${name}: a composition elsewhere, and one in the empty paragraph`, () => {
    const elsewhere = start();
    elsewhere.enter("Alpha");
    elsewhere.caret(elsewhere.find("Omega") + 5);
    elsewhere.compose("\u4eee\u540d");
    assert.equal(elsewhere.source, source("Alpha", "Omega\u4eee\u540d"));
    elsewhere.typeAfter("Alpha", "!", () => source("Alpha!", "Omega\u4eee\u540d"));

    const inside = start();
    inside.enter("Alpha");
    inside.compose("\u4eee\u540d");
    assert.equal(inside.source, source("Alpha", "\u4eee\u540d", "Omega"));
    inside.typeAfter("Omega", "!", () => source("Alpha", "\u4eee\u540d", "Omega!"));
  });
}

for (const container of containers) {
  const [name, format] = container;
  const source = (...paragraphs) => build(container, paragraphs);

  test(`${format} ${name}: a cancelled composition in the empty paragraph leaves it as it was`, () => {
    for (const atStart of [false, true]) {
      const cancel = options => {
        const session = new Session(source("Alpha", "Omega"), format);
        session.enter("Alpha", atStart);
        session.compose("\u304b\u306a", { cancelled: true, ...options });
        return session;
      };
      const after = typed => source("Alpha", "Omega").replace("After stays", `After stays${typed}`);
      const elsewhere = cancel();
      assert.equal(elsewhere.source, source("Alpha", "Omega"));
      assert.equal(elsewhere.blanks.length, 1);
      elsewhere.typeAfter("After stays", "ab", after);

      cancel().type("New", typed => atStart ? source(typed, "Alpha", "Omega") : source("Alpha", typed, "Omega"));

      const removed = cancel();
      assert.equal(removed.key("Backspace"), true);
      assert.equal(removed.blanks.length, 0);
      removed.typeAfter("After stays", "ab", after);

      const remote = cancel({ remote: source("Alpha", "Omega").replace("Before", "Remote") });
      assert.equal(remote.source, source("Alpha", "Omega").replace("Before", "Remote"));
      remote.typeAfter("After stays", "ab", typed => after(typed).replace("Before", "Remote"));
      remote.typeAfter("Omega", "!", () => after("ab").replace("Before", "Remote").replace("Omega", "Omega!"));
    }
  });
}

for (const container of [...containers, ...["markdown", "quarto", "latex", "typst"].map(format => ["top level", format, "", "", "\n"])]) {
  const [name, format] = container;
  test(`${format} ${name}: a word dragged into the empty paragraph moves there`, () => {
    const source = (...paragraphs) => build(container, paragraphs);
    const session = new Session(source("Alpha", "Omega big last"), format);
    session.enter("Alpha");
    const [blank] = session.blanks, from = session.find("big");
    session.dispatch(session.state.tr.setSelection(TextSelection.create(session.state.doc, from, from + 3)));
    // As prosemirror-view drops a dragged selection.
    const slice = session.state.selection.content(), drop = session.state.tr.deleteSelection();
    const target = drop.mapping.map(blank);
    session.dispatch(drop.replaceRange(target, target, slice).setMeta("uiEvent", "drop"));
    assert.equal(session.source, source("Alpha", "big", "Omega  last"));
    session.typeAfter("After stays", "!", () => source("Alpha", "big", "Omega  last").replace("After stays", "After stays!"));
  });
}

test("a paragraph that stays keeps CRLF line endings and indentation", () => {
  const block = containers.find(([name]) => name === "block");
  const source = (...paragraphs) => build(block, paragraphs).replaceAll("\n", "\r\n");
  const session = new Session(source("Alpha", "Omega"), "typst");
  session.enter("Alpha");
  session.typeAfter("Omega", "!", () => source("Alpha", "Omega!"));
  session.caret(session.blanks[0]);
  session.type("New", typed => source("Alpha", typed, "Omega!"));
});

// Enter in the empty last item, as the keymap in editor.js does it: the item leaves the source at once.
function leaveList(session, without) {
  session.caret(session.blanks[0]);
  const { state, source, format } = session, { map } = session.snapshots.get(source);
  let lifted = null;
  assert.equal(liftListItem(schema.nodes.list_item)(state, tr => { lifted = tr.setMeta("pendingParagraph", { action: "create", format }); }), true);
  const plan = leaveListPlan({ state, lifted, source, format, map, parse: (value, live) => session.toDoc(value, live) });
  assert.equal(Boolean(plan), true);
  session.dispatch(plan.removal);
  assert.equal(session.source, without);
  session.dispatch(plan.wait(session.state));
  assert.equal(session.source, without);
  assert.equal(session.state.selection.head, session.blanks[0]);
}

test("edits elsewhere are saved after Enter leaves a list and nothing is typed", () => {
  for (const [format, source] of [
    ["markdown", "- First.\n- Second.\n- \n\nAfter stays.\n"],
    ["quarto", "- First.\n- Second.\n- \n\nAfter stays.\n"],
    ["latex", "\\begin{itemize}\n\\item First.\n\\item Second.\n\\item \n\\end{itemize}\n\nAfter stays.\n"],
  ]) {
    const session = new Session(source, format);
    const items = () => {
      let count = 0;
      session.state.doc.descendants(node => { if (node.type.name === "list_item") count++; });
      return count;
    };
    assert.equal(items(), 3);
    const without = source.replace(/(?:- |\\item )\n(?=\n|\\end)/, "");
    leaveList(session, without);
    assert.equal(items(), 2);
    session.typeAfter("After stays.", "ab", typed => without.replace("After stays.", `After stays.${typed}`));
    assert.equal(items(), 2, "the empty item does not come back");
    assert.equal(session.blanks.length, 0);
    assert.equal(session.state.selection.head, session.find("After stays.ab") + "After stays.ab".length);
    session.typeAfter("First", "!", () => without.replace("After stays.", "After stays.ab").replace("First", "First!"));
  }
});
