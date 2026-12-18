import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, fillsBlankList, keptPlace, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { visibleInlineText } from "../../web/src/lib/prosemirror/escaped-text.js";
import { latexSourceSnapshot } from "../../web/src/lib/prosemirror/latex-item-spaces.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";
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
const formats = Object.keys(wrap);
const each = (name, run) => { for (const format of formats) test(`${format}: ${name}`, () => run(format, wrap[format])); };

// The checks of fromVisual in web/src/components/ProseMirrorPane.svelte. Null where it refuses the plan.
function applyAsFromVisual(old, plan) {
  const changes = [...plan.changes].sort((a, b) => a.from - b.from);
  let end = -1;
  for (const change of changes) {
    if (!Number.isInteger(change.from) || !Number.isInteger(change.to) || change.from < end || change.to < change.from ||
        change.to > old.length || old.slice(change.from, change.to) !== change.expected || typeof change.insert !== "string") return null;
    end = change.to;
  }
  if (new Set(changes.map(change => change.from)).size !== changes.length) return null;
  const result = [...changes].sort((a, b) => b.from - a.from).reduce((text, change) =>
    text.slice(0, change.from) + change.insert + text.slice(change.to), old);
  return result === plan.source ? result : null;
}

function exposeTrailing(node, format, inTable = false) {
  const table = inTable || ["table", "table_row", "table_cell"].includes(node.type);
  const blank = !table && (node.type === "paragraph" || node.type === "heading" && format !== "latex")
    ? /^[ \t]+/.exec(node.attrs?.trailing || "")?.[0] : null;
  if (blank) {
    node.attrs.trailing = node.attrs.trailing.slice(blank.length);
    node.content = [...(node.content || []), { type: "text", text: blank }];
  }
  for (const child of node.content || []) exposeTrailing(child, format, table);
  return node;
}

/** The editor's state and steps, in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit, setSource. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, committed: null, pending: [] });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format), live = value === this.source ? this.committed?.doc : null;
        exposeBlankParagraphs(json, live);
        if (live) exposeCommittedTableSpaces(json, live);
        if (live && format === "latex") exposeCommittedItemSpaces(json, live);
        return schema.nodeFromJSON(exposeTrailing(json, format));
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.keys = paragraphKeys({ format });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: [this.keys] });
    this.committed = this.state;
  }
  keepPending(state, applied = [], after = state) {
    if (!pendingBlankStays(this.pending, applied, state.doc, after.doc)) return;
    this.committed = state;
    this.pending = [];
    this.snapshots.clear();
  }
  dispatch(transaction) {
    const before = this.state;
    const { state, transactions } = before.applyTransaction(transaction);
    this.state = state;
    if (!transactions.some(tr => tr.docChanged)) {
      if (!this.pending.length) this.committed = state;
      return;
    }
    this.keepPending(before, transactions, state);
    this.pending.push(...transactions);
    if (transaction.getMeta("pendingParagraph")?.action === "create") return;
    const { source, format, committed, pending } = this;
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions: pending });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(applyAsFromVisual(source, plan), plan.source, `the host refused an edit of ${JSON.stringify(source)}`);
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions: pending });
    this.plan = plan;
    this.source = plan.source;
    this.committed = state;
    this.pending = [];
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(pending, format)) this.refresh(source, plan.changes, pending);
  }
  /** reconcileAfterCommit, for a text selection. */
  refresh(sourceForMap, changes, transactions) {
    const { state, format, source } = this, { doc, map: nextMap } = this.snapshots.get(source), { selection } = state;
    // A typed or pasted character that is saved escaped reads back as one inline object in LaTeX and Typst.
    const shown = node => visibleInlineText(node, 0, node.content.size, format);
    assert.equal(shown(state.doc), shown(doc), "the refresh keeps every paragraph");
    assert.equal(state.doc.content.size, doc.content.size, "the refresh keeps every position");
    const aligned = fillsBlankList(transactions) ? state.doc.content.size === doc.content.size
      : (format === "latex" || !selection.$head.parent.content.size) && sameTextLayout(state.doc, doc);
    const transaction = applyProjectionUpdate(state.tr, doc);
    if (!transaction.docChanged) return;
    const { map } = this.snapshots.get(sourceForMap), mapping = new Mapping();
    for (const { mapping: own } of transactions) mapping.appendMapping(own);
    const inverse = mapping.invert();
    const toVisual = (offset, assoc) => offset == null ? null : nextMap.toVisual(offset, assoc) ??
      (source[offset - 1] === "\\" ? nextMap.toVisual(offset - 1, assoc) : null);
    const place = (pos, assoc) => (aligned ? pos : format === "typst" || format === "latex" ? keptPlace(state.doc, doc, pos, format) : null) ??
      toVisual(mapSourceOffset(map.toSource(inverse.map(pos, assoc), assoc), changes, assoc), assoc);
    const { anchor, head, empty } = selection;
    const nextAnchor = place(anchor, empty || anchor > head ? 1 : -1), nextHead = place(head, empty || head >= anchor ? 1 : -1);
    transaction.setSelection(nextAnchor != null && nextHead != null
      ? TextSelection.between(transaction.doc.resolve(nextAnchor), transaction.doc.resolve(nextHead))
      : Selection.near(transaction.doc.resolve(Math.min(selection.from, transaction.doc.content.size))));
    this.state = state.apply(transaction.setMeta("addToHistory", false));
    this.committed = this.state;
  }
  /** Undo, redo and remote edits replace the source. */
  setSource(next) {
    this.keepPending(this.state);
    const { source, format, snapshots } = this, { selection } = this.committed;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const oldMap = snapshots.get(source).map;
    const snapshot = format === "latex" ? latexSourceSnapshot(snapshots, source, next, changes) : snapshots.get(next);
    const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    const { doc, map } = kept?.snapshot ?? snapshot;
    const head = kept?.caret ?? map.toVisual(changes.mapPos(oldMap.toSource(selection.head, 1), 1), 1);
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys], selection: TextSelection.create(doc, head) });
    this.committed = this.state;
    this.pending = [];
    assert.ok(snapshots.get(next).doc.eq(doc), "the cache holds the document that the view shows");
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
  remove(text) {
    const from = this.find(text);
    // A user's caret is at the text that goes away.
    this.caret(from);
    this.dispatch(this.state.tr.delete(from, from + text.length));
  }
  key(key) {
    const session = this;
    const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    return this.keys.props.handleKeyDown.call(this.keys, view, { key });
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
  get blank() { return this.state.selection.$head.parent.content.size === 0; }
  get paragraphs() {
    const texts = [];
    this.state.doc.forEach(node => { if (!node.type.name.startsWith("metadata")) texts.push(node.textContent); });
    return texts.join("|");
  }
}
const three = (second, first = "First", third = "Third") => `${first}\n\n${second}\n\n${third}`;

each("text typed in an emptied paragraph goes back to its place", (format, page) => {
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  assert.equal(session.source, page(three("")));
  assert.equal(session.paragraphs, "First||Third");
  assert.equal(session.blank, true);
  session.type("New", typed => page(three(typed)));
  session.typeAfter("Third", "!?", typed => page(three("New", "First", `Third${typed}`)));
});

each("other blocks stay editable beside an emptied paragraph", (format, page) => {
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  session.typeAfter("Third", "ab", typed => page(three("", "First", `Third${typed}`)));
  session.typeAfter("First", "cd", typed => page(three("", `First${typed}`, "Thirdab")));
  assert.equal(session.paragraphs, "Firstcd||Thirdab");
  session.caret(session.find("Thirdab") - 2);
  assert.equal(session.blank, true);
  session.type("New", typed => page(three(typed, "Firstcd", "Thirdab")));
});

each("emptying by character, and emptying again, is the same", (format, page) => {
  const session = new Session(page(three("Word")), format);
  for (const word of ["Word", "Again"]) {
    const from = session.find(word);
    session.caret(from + word.length);
    for (let end = word.length; end; end--) session.dispatch(session.state.tr.delete(from + end - 1, from + end));
    assert.equal(session.source, page(three("")));
    assert.equal(session.paragraphs, "First||Third");
    session.type("Again", typed => page(three(typed)));
  }
});

each("the first, last and only paragraph can be emptied and filled", (format, page) => {
  const first = new Session(page("First\n\nSecond"), format);
  first.remove("First");
  assert.equal(first.source, page("\n\nSecond"));
  first.typeAfter("Second", "!", () => page("\n\nSecond!"));
  first.caret(first.find("Second") - 2);
  first.type("New", typed => page(`${typed}\n\nSecond!`));

  const last = new Session(page("First\n\nSecond"), format);
  last.remove("Second");
  last.type("New", typed => page(`First\n\n${typed}`));

  const only = new Session(page("Only"), format);
  only.remove("Only");
  assert.equal(only.source, page(""));
  only.type("New", typed => page(typed));
});

each("CRLF line endings stay", (format, page) => {
  const crlf = body => page(body).replaceAll("\n", "\r\n");
  const session = new Session(crlf(three("Second")), format);
  session.remove("Second");
  session.typeAfter("Third", "!", () => crlf(three("", "First", "Third!")));
  session.caret(session.find("Third") - 2);
  session.type("New", typed => crlf(three(typed, "First", "Third!")));
});

each("two emptied paragraphs in a row keep their order", (format, page) => {
  const session = new Session(page("First\n\nSecond\n\nThird\n\nFourth"), format);
  session.remove("Second");
  session.remove("Third");
  session.type("Three", typed => page(`First\n\n\n\n${typed}\n\nFourth`));
  session.caret(session.find("Three") - 2);
  session.type("Two", typed => page(`First\n\n${typed}\n\nThree\n\nFourth`));
});

each("a space typed first stays with the text", (format, page) => {
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  session.type(" New", typed => page(three(typed)));
  session.typeAfter("Third", "!", () => page(three(" New", "First", "Third!")));
});

for (const [format, neighbours] of Object.entries({
  markdown: [["**Bold**", "**Other**"], ["[Link](https://a.org)", "[Other](https://b.org)"], ["# One", "# Two"]],
  quarto: [["*Bold*", "*Other*"], ["[Link](https://a.org)", "[Other](https://b.org)"], ["# One", "# Two"]],
  latex: [["\\textbf{Bold}", "\\emph{Other}"], ["\\href{https://a.org}{Link}", "\\href{https://b.org}{Other}"], ["\\section{One}", "\\section{Two}"]],
  typst: [["*Bold*", "_Other_"], ['#link("https://a.org")[Link]', '#link("https://b.org")[Other]'], ["= One", "= Two"]],
})) {
  for (const [before, after] of neighbours) {
    test(`${format}: text typed between ${before} and ${after} stays outside both`, () => {
      const page = body => wrap[format](three(body, before, after));
      const session = new Session(page("Second"), format);
      session.remove("Second");
      assert.equal(session.source, page(""));
      session.type("New", page);
    });
  }
}

each("Backspace and Delete remove an emptied paragraph from the view only", (format, page) => {
  for (const [key, place] of [["Backspace", null], ["Delete", null], ["Backspace", "Third"], ["Delete", "First"]]) {
    const session = new Session(page(three("Second")), format);
    session.remove("Second");
    if (place) session.caret(session.find(place) + (key === "Delete" ? place.length : 0));
    assert.equal(session.key(key), true);
    assert.equal(session.source, page(three("")), "the blank lines stay");
    assert.equal(session.paragraphs, "First|Third");
    session.typeAfter("Third", "ab", typed => page(three("", "First", `Third${typed}`)));
    session.typeAfter("First", "cd", typed => page(three("", `First${typed}`, "Thirdab")));
  }
});

each("undo of the new text keeps the blank paragraph and the caret", (format, page) => {
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  session.type("Words");
  session.setSource(page(three("")));
  assert.equal(session.paragraphs, "First||Third");
  assert.equal(session.blank, true);
  session.type("New", typed => page(three(typed)));
  session.setSource(page(three("")));
  session.setSource(page(three("Second")));
  assert.equal(session.paragraphs, "First|Second|Third");
  session.typeAfter("Third", "!", () => page(three("Second", "First", "Third!")));
});

each("a remote edit keeps the blank paragraph and the caret", (format, page) => {
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  session.setSource(page(three("", "Remote First")));
  session.setSource(page(three("", "Remote First", "Remote Third")));
  assert.equal(session.paragraphs, "Remote First||Remote Third");
  assert.equal(session.blank, true);
  session.type("New", typed => page(three(typed, "Remote First", "Remote Third")));

  // A peer that empties the caret's own paragraph leaves the caret in place too.
  const peer = new Session(page(three("Second")), format);
  peer.caret(peer.find("Second") + 3);
  peer.setSource(page(three("")));
  assert.equal(peer.blank, true);
  peer.type("New", typed => page(three(typed)));
});

each("a caret beside its own text is not moved to a blank paragraph", (format, page) => {
  const session = new Session(page("First\n\nSecond"), format);
  session.caret(session.find("First") + 5);
  session.setSource(page("First\n\nRemote\n\nSecond"));
  assert.equal(session.paragraphs, "First|Remote|Second");
  session.type("!", () => page("First!\n\nRemote\n\nSecond"));
});

each("a blank paragraph that Enter left behind stays editable", (format, page) => {
  const session = new Session(page("First\n\nThird"), format);
  session.caret(session.find("First") + 5);
  assert.equal(session.key("Enter"), true);
  assert.equal(session.source, page("First\n\nThird"), "a blank paragraph alone changes nothing");
  session.typeAfter("Third", "ab", typed => page(`First\n\nThird${typed}`));
  assert.equal(session.paragraphs, "First||Thirdab");
  session.caret(session.find("Third") - 2);
  session.type("New", typed => page(three(typed, "First", "Thirdab")));

  const remote = new Session(page("First\n\nThird"), format);
  remote.caret(remote.find("First") + 5);
  remote.key("Enter");
  remote.setSource(page("First\n\nRemote Third"));
  assert.equal(remote.blank, true);
  remote.type("New", typed => page(three(typed, "First", "Remote Third")));
});

each("Enter in a blank paragraph adds nothing, so its text keeps its blank lines", (format, page) => {
  const session = new Session(page("First\n\nThird"), format);
  session.caret(session.find("First") + 5);
  session.key("Enter");
  session.caret(session.find("Third") + 5);
  session.key("Enter");
  session.caret(session.find("Third") - 2);
  assert.equal(session.key("Enter"), true);
  assert.equal(session.paragraphs, "First||Third|");
  session.type("New", typed => page(three(typed)));
  session.typeAfter("Third", "!", () => page(three("New", "First", "Third!")));
  session.caret(session.state.doc.content.size - 1);
  session.type("Last", typed => page(`${three("New", "First", "Third!")}\n\n${typed}`));

  const emptied = new Session(page(three("Second")), format);
  emptied.remove("Second");
  assert.equal(emptied.key("Enter"), true);
  assert.equal(emptied.paragraphs, "First||Third");
  emptied.type("New", typed => page(three(typed)));
});

each("Enter beside a blank paragraph writes separate paragraphs", (format, page) => {
  const open = () => {
    const session = new Session(page("First\n\nThird"), format);
    session.caret(session.find("First") + 5);
    session.key("Enter");
    session.typeAfter("Third", "!", () => page("First\n\nThird!"));
    return session;
  };
  for (const [needle, offset, order] of [["Third", 0, "First||New|Third!"], ["First", 5, "First|New||Third!"]]) {
    const session = open();
    session.caret(session.find(needle) + offset);
    session.key("Enter");
    session.type("New", typed => page(three(typed, "First", "Third!")));
    assert.equal(session.paragraphs, order);
    session.typeAfter("Third!", "?", () => page(three("New", "First", "Third!?")));
    session.typeAfter("First", "!", () => page(three("New", "First!", "Third!?")));
  }
});

// A paste as prosemirror-view dispatches it, then the caret as reconcileAfterCommit maps it.
function paste(session, texts) {
  const { format, source, state: { selection: { head } } } = session;
  const at = session.snapshots.get(source).map.toSource(head, 1);
  const rows = texts.map(text => schema.nodes.paragraph.create({ format }, schema.text(text)));
  session.dispatch(session.state.tr.replaceSelection(new Slice(Fragment.from(rows), 1, 1)).setMeta("paste", true));
  const caret = session.snapshots.get(session.source).map.toVisual(mapSourceOffset(at, session.plan.changes, 1), 1);
  assert.equal(caret, session.state.selection.head, "the caret stays after the pasted text");
}

each("paragraphs pasted into a blank paragraph stay separate", (format, page) => {
  for (const texts of [["one", "two"], ["one"]]) {
    const body = texts.join("\n\n");
    const entered = new Session(page("First\n\nThird"), format);
    entered.caret(entered.find("First") + 5);
    entered.key("Enter");
    entered.typeAfter("Third", "!", () => page("First\n\nThird!"));
    entered.caret(entered.find("Third") - 2);
    assert.equal(entered.blank, true);
    const emptied = new Session(page(three("Second", "First", "Third!")), format);
    emptied.remove("Second");
    assert.equal(emptied.blank, true);
    for (const session of [entered, emptied]) {
      paste(session, texts);
      assert.equal(session.source, page(three(body, "First", "Third!")));
      session.type("X", typed => page(three(body + typed, "First", "Third!")));
      session.typeAfter("First", "!", () => page(three(`${body}X`, "First!", "Third!")));
    }
  }
});

// Real Vim keys; what Vim leaves alone goes to the paragraph keys.
function vimKeys(session) {
  const vim = visualVim({});
  const view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
  return (...keys) => {
    for (const key of keys) if (!vim.props.handleKeyDown.call(vim, view, { key, preventDefault() {} })) session.key(key);
  };
}

each("Vim p beside a blank paragraph writes a separate paragraph", (format, page) => {
  for (const [blank, order] of [[true, "First||X|Third"], [false, "First|X||Third"]]) {
    const session = new Session(page(three("X")), format), press = vimKeys(session);
    session.caret(session.find("X"));
    press("d", "d");
    assert.equal(session.source, page("First\n\nThird"));
    session.caret(session.find("First"));
    press("A", "Enter", "Escape");
    session.caret(blank ? session.find("Third") - 2 : session.find("First"));
    press("p");
    assert.equal(session.source, page(three("X")));
    assert.equal(session.paragraphs, order);
    session.typeAfter("Third", "!", () => page(three("X", "First", "Third!")));
    session.typeAfter("X", "Y", () => page(three("XY", "First", "Third!")));
  }

  const last = new Session(page("First\n\nX"), format), press = vimKeys(last);
  last.caret(last.find("X"));
  press("d", "d");
  assert.equal(last.source, page("First"));
  last.caret(last.find("First"));
  press("A", "Enter", "Escape");
  last.caret(last.state.doc.content.size - 1);
  assert.equal(last.blank, true);
  press("p");
  assert.equal(last.source, page("First\n\nX"));
  last.typeAfter("First", "!", () => page("First!\n\nX"));
});

test("Vim p between a heading and the text on its next line keeps that text apart", () => {
  const session = new Session("= One\nThird\n\nX", "typst"), press = vimKeys(session);
  session.caret(session.find("X"));
  press("d", "d");
  session.caret(session.find("One"));
  press("p");
  assert.equal(session.source, "= One\n\nX\n\nThird");
  session.typeAfter("Third", "!", () => "= One\n\nX\n\nThird!");
});

const marked = {
  markdown: text => `## ${text}`, quarto: text => `## ${text}`, latex: text => `\\subsection{${text}}`, typst: text => `== ${text}`,
};
// Choose Heading 2, as the toolbar command does, or go back to a paragraph.
function restyle(session, level = 2) {
  const { tr, selection: { $from } } = session.state;
  const attrs = { level, ...(session.format === "latex" ? { command: "subsection" } : {}) };
  session.dispatch(level ? tr.setBlockType($from.pos, $from.pos, schema.nodes.heading, attrs) : tr.setBlockType($from.pos, $from.pos, schema.nodes.paragraph));
}
const style = session => session.state.selection.$head.parent.type.name;

each("a heading chosen in a blank paragraph is written with its first character", (format, page) => {
  const heading = text => marked[format](text);
  const emptied = new Session(page(three("Second")), format);
  emptied.remove("Second");
  const entered = new Session(page("First\n\nThird"), format);
  entered.caret(entered.find("First") + 5);
  entered.key("Enter");
  for (const [session, blank] of [[emptied, (first, third) => three("", first, third)], [entered, (first, third) => `${first}\n\n${third}`]]) {
    restyle(session);
    assert.equal(session.source, page(blank("First", "Third")), "a heading without a title is not written");
    session.typeAfter("Third", "!", () => page(blank("First", "Third!")));
    session.caret(session.find("Third") - 2);
    assert.equal(style(session), "heading");
    session.type("Title", typed => page(three(heading(typed), "First", "Third!")));
    session.typeAfter("First", "ab", typed => page(three(heading("Title"), `First${typed}`, "Third!")));
    session.typeAfter("Title", " two", typed => page(three(heading(`Title${typed}`), "Firstab", "Third!")));
    session.typeAfter("Third!", "?", () => page(three(heading("Title two"), "Firstab", "Third!?")));
  }
});

each("a blank heading can become a paragraph again", (format, page) => {
  const session = new Session(page("First\n\nThird"), format);
  session.caret(session.find("First") + 5);
  session.key("Enter");
  restyle(session);
  restyle(session, 0);
  assert.equal(style(session), "paragraph");
  session.type("New", typed => page(three(typed)));
  session.typeAfter("Third", "!", () => page(three("New", "First", "Third!")));
});

each("a heading that loses its title leaves other blocks editable", (format, page) => {
  const heading = text => marked[format](text);
  const session = new Session(page(three(heading("Ab"))), format);
  const from = session.find("Ab");
  session.caret(from + 2);
  session.dispatch(session.state.tr.delete(from + 1, from + 2));
  assert.equal(session.source, page(three(heading("A"))));
  session.dispatch(session.state.tr.delete(from, from + 1));
  const empty = format === "latex" ? heading("") : "";
  assert.equal(session.source, page(three(empty)));
  session.typeAfter("Third", "!", () => page(three(empty, "First", "Third!")));
  session.caret(session.find("Third") - 2);
  session.type("New", typed => page(three(heading(typed), "First", "Third!")));
});

each("a space typed first in a blank heading changes nothing", (format, page) => {
  const heading = text => marked[format](text);
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  restyle(session);
  session.type(" ", () => page(three("")));
  session.typeAfter("Third", "!", () => page(three("", "First", "Third!")));
  session.caret(session.find("Third") - 2);
  session.type(" ", () => page(three("", "First", "Third!")));
  session.type("Title", typed => page(three(heading(typed), "First", "Third!")));
  session.typeAfter("First", "!", () => page(three(heading("Title"), "First!", "Third!")));
});

each("a heading without its first word, then with only a space, leaves other blocks editable", (format, page) => {
  const heading = text => marked[format](text);
  const session = new Session(page(three(heading("A b"))), format);
  const from = session.find("A b");
  session.caret(from);
  session.dispatch(session.state.tr.delete(from, from + 1));
  assert.equal(session.source, page(three(heading(" b"))));
  session.typeAfter("Third", "!", () => page(three(heading(" b"), "First", "Third!")));
  session.caret(from);
  session.type("Cd", typed => page(three(heading(`${typed} b`), "First", "Third!")));
  session.dispatch(session.state.tr.delete(from, from + 2));
  session.caret(from + 2);
  session.dispatch(session.state.tr.delete(from + 1, from + 2));
  const empty = format === "latex" ? heading("") : "";
  assert.equal(session.source, page(three(empty, "First", "Third!")));
  session.typeAfter("First", "!", () => page(three(empty, "First!", "Third!")));
  session.caret(from + 1);
  session.type("New", typed => page(three(heading(typed), "First!", "Third!")));
});

each("text and paragraphs pasted into a blank heading are written", (format, page) => {
  const heading = text => marked[format](text);
  for (const texts of [["_one"], [" one"], ...(format === "latex" ? [] : [["one", "two"], ["one", "- two", "three"]])]) {
    const session = new Session(page(three("Second")), format);
    session.remove("Second");
    restyle(session);
    const rows = texts.map(text => schema.nodes.paragraph.create({ format }, schema.text(text)));
    session.dispatch(session.state.tr.replaceSelection(new Slice(Fragment.from(rows), 1, 1)).setMeta("paste", true));
    const [title, ...rest] = texts.map(text => text.replace("_", "\\_").replace("- ", "\\- "));
    const body = [heading(title), ...rest].join("\n\n");
    assert.equal(session.source, page(three(body)));
    const { $head } = session.state.selection;
    assert.equal(`${$head.parent.type.name}:${$head.parentOffset}`, `${texts.length > 1 ? "paragraph" : "heading"}:${texts.at(-1).length}`, "the caret stays after the pasted text");
    session.typeAfter("Third", "!", () => page(three(body, "First", "Third!")));
    session.typeAfter("First", "!", () => page(three(body, "First!", "Third!")));
    session.typeAfter(/[a-z]+$/.exec(texts.at(-1))[0], "X", () => page(three(rest.length ? `${body}X` : heading(`${title}X`), "First!", "Third!")));
  }
});

each("a special first character or marker in a blank heading stays text", (format, page) => {
  const native = text => marked[format](text.replace(format === "latex" ? /[#_]/g : /[#_*[]/g, "\\$&"));
  for (const text of ["*a", "#a", "_a", "[a", "# x", "- x", "+ x", "= x", "1. x", "a # b"]) {
    const session = new Session(page(three("Second")), format);
    session.remove("Second");
    restyle(session);
    session.type(text, typed => page(three(native(typed))));
    session.typeAfter("Third", "!", () => page(three(native(text), "First", "Third!")));
  }
});

for (const [format, headings] of Object.entries({
  markdown: [["## Title", " {#sec-a}"], ["## Title", " ##"], ["## Title", " ## {#sec-a}"]],
  quarto: [["## Title", " {#sec-a}"], ["## Title", " ##"]],
  typst: [["== Title", " <sec-a>"], ["== Title", "\n<sec-a>"]],
})) {
  test(`${format}: a space typed at the end of a title, before its attributes or label, does not block edits`, () => {
    for (const [title, suffix] of headings) {
      const page = (typed, third = "Third") => wrap[format](three(`${title}${typed}${suffix}`, "First", third));
      const session = new Session(page(""), format);
      session.typeAfter("Title", " ", typed => page(typed));
      session.typeAfter("Third", "!", () => page(" ", "Third!"));
      session.typeAfter("Title ", "two", typed => page(` ${typed}`, "Third!"));
      session.typeAfter("Third!", "?", () => page(" two", "Third!?"));
    }
  });
}

for (const [format, headings] of Object.entries({
  markdown: [["## ", " {#sec-a}"], ["## ", " ##"], ["## ", " ## {#sec-a}"]],
  quarto: [["## ", " {#sec-a}"], ["## ", " ##"]],
  typst: [["== ", " <sec-a>"], ["== ", "\n<sec-a>"]],
  latex: [["\\subsection{", "}\\label{sec-a}"], ["\\subsection{", "}\n\\label{sec-a}"]],
})) {
  const inTitle = session => {
    let at = null;
    session.state.doc.descendants((node, pos) => { if (node.type.name === "heading" && !node.childCount) at = pos + 1; });
    assert.notEqual(at, null, "missing a heading without a title");
    session.caret(at);
  };
  test(`${format}: a title before an id, a label or closing marks can be deleted and typed again`, () => {
    for (const [open, close] of headings) {
      const page = (title, third = "Third") => wrap[format](three(open + title + close, "First", third));
      const session = new Session(page("Title"), format);
      session.remove("Title");
      assert.equal(session.source, page(""));
      session.typeAfter("Third", "!", () => page("", "Third!"));
      inTitle(session);
      session.type("New", typed => page(typed, "Third!"));
      session.setSource(page("", "Third!"));
      session.type("Other", typed => page(typed, "Third!"));
      session.typeAfter("Third!", "?", () => page("Other", "Third!?"));

      const reopened = new Session(page(""), format);
      inTitle(reopened);
      reopened.type("New one", typed => page(typed));
      reopened.typeAfter("Third", "!", () => page("New one", "Third!"));
    }
  });

  test(`${format}: a whole title before an id, a label or closing marks can be replaced by typing`, () => {
    for (const [open, close] of headings) {
      const page = (title, third = "Third") => wrap[format](three(open + title + close, "First", third));
      for (const [key, title] of [["N", "N"], ["#", "\\#"], [" ", ""]]) {
        const session = new Session(page("Title"), format), from = session.find("Title");
        // Typing replaces what the user has selected, so the caret ends up in the title.
        session.dispatch(session.state.tr.setSelection(TextSelection.create(session.state.doc, from, from + "Title".length)));
        session.dispatch(session.state.tr.insertText(key));
        assert.equal(session.source, page(title));
        session.typeAfter("Third", "!", () => page(title, "Third!"));
      }
    }
  });
}

test("text right after the label of a Typst heading without a title stays a paragraph", () => {
  for (const source of ["Text\n== \n<sec-a>\nBody", "Text\n== <sec-a>\nBody"]) {
    assert.equal(parse(source, "typst").content.map(node => node.type).join(), "paragraph,heading,paragraph");
  }
});

test("the first text of a title gets a space before an id, a label or closing marks", () => {
  for (const [format, open, close] of [["markdown", "## ", "{#sec-a}"], ["markdown", "## ", "##"], ["quarto", "## ", "{#sec-a}"], ["typst", "== ", "<sec-a>"]]) {
    const page = (title, third = "Third") => wrap[format](three(open + title + close, "First", third));
    const session = new Session(page(""), format);
    session.typeAfter("Third", "!", () => page("", "Third!"));
    session.caret(session.find("First") + "First".length + 2);
    session.type("New", typed => page(`${typed} `, "Third!"));
    session.typeAfter("First", "?", () => page("New ", "Third!").replace("First", "First?"));
  }
});

each("Vim d d and p work beside a blank heading", (format, page) => {
  const heading = text => marked[format](text);
  const session = new Session(page(three("X")), format), press = vimKeys(session);
  session.caret(session.find("X"));
  press("d", "d");
  session.caret(session.find("First"));
  press("A", "Enter", "Escape");
  session.caret(session.find("Third") - 2);
  restyle(session);
  press("p");
  assert.equal(session.source, page(three("X")));
  session.caret(session.find("X") - 2);
  assert.equal(style(session), "heading");
  session.type("New", typed => page(three(`${heading(typed)}\n\nX`)));
  session.typeAfter("Third", "!", () => page(three(`${heading("New")}\n\nX`, "First", "Third!")));

  const blank = new Session(page("First\n\nThird"), format), keys = vimKeys(blank);
  blank.caret(blank.find("First"));
  keys("A", "Enter", "Escape");
  blank.caret(blank.find("Third") - 2);
  restyle(blank);
  keys("d", "d");
  blank.typeAfter("Third", "!", () => page("First\n\nThird!"));
});

each("undo and a remote edit keep a blank heading", (format, page) => {
  const heading = text => marked[format](text);
  const session = new Session(page(three("Second")), format);
  session.remove("Second");
  restyle(session);
  session.setSource(page(three("", "Remote First")));
  assert.equal(style(session), "heading");
  session.type("New", typed => page(three(heading(typed), "Remote First")));
  session.setSource(page(three("", "Remote First")));
  assert.equal(style(session), "heading");
  session.type("Other", typed => page(three(heading(typed), "Remote First")));
});

test("Vim p after a trailing no-break space leaves the space in its paragraph", () => {
  for (const format of ["markdown", "quarto"]) {
    const page = body => wrap[format](`First\u00a0\n\n${body}`);
    const session = new Session(page("X\n\nThird"), format), press = vimKeys(session);
    session.caret(session.find("X"));
    press("d", "d");
    assert.equal(session.source, page("Third"));
    session.caret(session.find("First"));
    press("p");
    assert.equal(session.source, page("X\n\nThird"));
    session.typeAfter("Third", "!", () => page("X\n\nThird!"));
  }
});

test("text typed after a hidden comment without a line ending stays out of it", () => {
  for (const [format, comment] of [["markdown", "<!-- note -->"], ["quarto", "<!-- note -->"], ["latex", "% note"], ["typst", "// note"]]) {
    const session = new Session(`First\n\n${comment}`, format);
    session.caret(session.find("First") + 5);
    session.key("Enter");
    session.typeAfter("First", "!", () => `First!\n\n${comment}`);
    session.caret(session.state.doc.content.size - 1);
    session.type("New", typed => `First!\n\n${comment}\n${typed}`);
    session.typeAfter("First!", "?", () => `First!?\n\n${comment}\nNew`);
  }
});

test("a hidden comment in the gap stays", () => {
  for (const [format, comment] of [["markdown", "<!-- note -->"], ["latex", "% note"], ["typst", "// note"]]) {
    const page = body => wrap[format](`First\n\n${comment}\n\n${body}\n\nThird`);
    const session = new Session(page("Second"), format);
    session.remove("Second");
    assert.equal(session.source, page(""));
    session.type("New", page);
  }
});

test("a paragraph that holds only a no-break space is not a blank paragraph", () => {
  for (const format of ["markdown", "quarto"]) {
    const page = body => wrap[format](`First\n\n\u00a0\n\n${body}`);
    const session = new Session(page("Second\n\nThird"), format);
    session.remove("Second");
    assert.equal(session.source, page("\n\nThird"));
    session.typeAfter("Third", "!", () => page("\n\nThird!"));
    session.caret(session.find("Third") - 2);
    assert.equal(session.blank, true);
    session.type("New", typed => page(`${typed}\n\nThird!`));
    session.typeAfter("Third!", "?", () => page("New\n\nThird!?"));
    session.typeAfter("First", "!", () => page("New\n\nThird!?").replace("First", "First!"));

    // A parser may show the space as the text of its own paragraph.
    const paragraph = (text, raw = `${text}\n\n`) => ({
      type: "paragraph", attrs: { raw, format, leading: "", trailing: raw.slice(text.length) }, ...(text ? { content: [{ type: "text", text }] } : {}),
    });
    const doc = (...content) => ({ type: "doc", attrs: { format, prefix: "", suffix: "" }, content });
    const live = schema.nodeFromJSON(doc(paragraph("First"), paragraph("\u00a0"), paragraph("", "\n\n"), paragraph("Third", "Third")));
    const parsed = doc(paragraph("First"), paragraph("\u00a0", "\u00a0\n\n\n\n"), paragraph("Third", "Third"));
    exposeBlankParagraphs(parsed, live);
    assert.equal(parsed.content.map(node => node.content?.[0].text ?? "").join("|"), "First|\u00a0||Third");
    assert.equal(parsed.content.map(node => node.attrs.raw).join(""), "First\n\n\u00a0\n\n\n\nThird");
  }
});

test("a no-break space typed first in an emptied paragraph stays with the text", () => {
  for (const format of ["markdown", "quarto"]) {
    const page = body => wrap[format](three(body));
    const session = new Session(page("Second"), format);
    session.remove("Second");
    session.type("\u00a0New", page);
  }
});

test("the last paragraph of a container can be emptied and filled", () => {
  for (const [format, page] of [
    ["quarto", body => `::: {.column-margin}\n${body}\n:::\n\nAfter`],
    ["quarto", body => `::: {.callout-note}\n${body}\n:::\n\nAfter`],
    ["markdown", body => `::: {.note}\n${body}\n:::\n\nAfter`],
    ["latex", body => wrap.latex(`\\begin{proof}\n${body}\n\\end{proof}\n\nAfter`)],
  ]) {
    const session = new Session(page("First\n\nSecond"), format);
    session.remove("Second");
    assert.equal(session.source, page("First\n\n"));
    session.type("New", typed => page(`First\n\n${typed}`));
    session.typeAfter("First", "!", () => page("First!\n\nNew"));
    session.typeAfter("After", "!", () => `${page("First!\n\nNew").replace("After", "After!")}`);
  }
});

test("a paragraph in the middle of a container can be emptied and filled", () => {
  for (const [format, page] of [
    ["quarto", body => `::: {.callout-note}\n${body}\n:::\n\nAfter`],
    ["latex", body => wrap.latex(`\\begin{proof}\n${body}\n\\end{proof}\n\nAfter`)],
  ]) {
    const session = new Session(page(three("Second")), format);
    session.remove("Second");
    assert.equal(session.source, page(three("")));
    session.type("New", typed => page(three(typed)));
    session.typeAfter("Third", "!", () => page(three("New", "First", "Third!")));
  }
});
