import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { setBlockType } from "prosemirror-commands";
import { wrapInList, liftListItem } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { splitItem } from "../../web/src/lib/prosemirror/latex-item-label.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror/latex-item-text.js";
import { blockCommand, paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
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

/** The editor's state and steps, as in empty-paragraph.test.mjs. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, committed: null, pending: [] });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format), live = value === this.source ? this.committed?.doc : null;
        exposeBlankParagraphs(json, live);
        if (live && format === "latex") exposeCommittedItemSpaces(json, live);
        return schema.nodeFromJSON(json);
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
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "no two changes start at the same offset");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions: pending });
    this.source = plan.source;
    this.committed = state;
    this.pending = [];
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(pending, format)) this.refresh();
  }
  refresh() {
    const { doc } = this.snapshots.get(this.source), { anchor, head } = this.state.selection;
    assert.equal(doc.content.size, this.state.doc.content.size, "the refresh keeps every position");
    const transaction = applyProjectionUpdate(this.state.tr, doc);
    this.state = this.state.apply(transaction.setSelection(TextSelection.create(transaction.doc, anchor, head)));
    this.committed = this.state;
  }
  /** Undo, redo and remote edits replace the source. */
  setSource(next, stays = true) {
    this.keepPending(this.state);
    const { source, format, snapshots } = this, { selection } = this.committed;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const kept = keepBlankParagraph({
      snapshots, snapshot: snapshots.get(next), selection, map: snapshots.get(source).map, before: source, after: next, changes, format,
    });
    if (stays) assert.equal(Boolean(kept), true, "the blank list stays");
    const { doc } = kept?.snapshot ?? snapshots.get(next);
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys], selection: kept ? TextSelection.create(doc, kept.caret) : TextSelection.atStart(doc) });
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
    const item = schema.nodes.list_item, { map } = this.snapshots.get(this.source);
    this.run((state, dispatch) => state.selection.$head.parent.content.size ? splitItem(item)(state, dispatch)
      : liftListItem(item)(state, tr => {
        if (!blankParagraphAt(map, state.selection.head)) tr.setMeta("pendingParagraph", { action: "create", format: this.format });
        dispatch(tr);
      }));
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
          assert.equal(session.source, before);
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
