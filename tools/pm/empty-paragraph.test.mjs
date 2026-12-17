import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { latexSourceSnapshot } from "../../web/src/lib/prosemirror/latex-item-spaces.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror/latex-item-text.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";
import { visualVim } from "../../web/src/lib/prosemirror/vim.js";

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
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format });
    this.plan = plan;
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
