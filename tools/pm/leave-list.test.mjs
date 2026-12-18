import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { joinBackward } from "prosemirror-commands";
import { Schema } from "prosemirror-model";
import { liftListItem } from "prosemirror-schema-list";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { splitItem } from "../../web/src/lib/prosemirror/latex-item-label.js";
import { latexSourceSnapshot } from "../../web/src/lib/prosemirror/latex-item-spaces.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { leaveListPlan, resumeAfterList } from "../../web/src/lib/prosemirror/leave-list.js";
import { leaveWaiting, paragraphKeys, waitAgain, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const item = schema.nodes.list_item;

/** The editor's state and steps, as in container-blank.test.mjs, for an Enter that leaves a list. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, committed: null, pending: [], plans: [], refuse: false });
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
    const { source, format, committed, state, pending } = this;
    const waiting = waitAgain(pending, state), afterList = typeof pending[0]?.getMeta("pendingParagraph")?.leftFrom === "string";
    const plan = waiting && afterList ? { reason: "no-text-yet" }
      : planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions: pending });
    if (plan.reason && waiting) {
      const spaces = state.selection.$from.parent.textContent;
      Object.assign(this, { state: waiting, pending: [pending[0]] });
      if (!afterList && waiting.selection.$from.depth === 1) this.keepPending(waiting);
      if (!this.pending.length) this.dispatch(this.state.tr.insertText(spaces));
      return;
    }
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "the host refuses two changes at one place");
    if (this.refuse) return;
    this.plans.push(Boolean(transaction.getMeta("isolateUndo")));
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions: pending });
    this.source = plan.source;
    this.committed = state;
    this.pending = [];
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(pending, format)) this.refresh();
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
    const { source, format, snapshots } = this;
    // A ChangeSet counts CRLF as one character. The editor also takes a source without changes.
    const changes = source.includes("\r") ? null
      : ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const parseNext = () => format === "latex" ? latexSourceSnapshot(snapshots, source, next, changes) : snapshots.get(next);
    const left = leaveWaiting(this.committed, this.pending, this.state);
    const resumed = !left && this.pending.length
      ? resumeAfterList({ pending: this.pending, map: snapshots.get(source).map, parseNext, source, next, changes, format }) : null;
    if (!resumed) this.keepPending(this.state);
    if (left && this.pending.length) Object.assign(this, { state: left, committed: left, pending: [] });
    const { selection } = this.pending.length ? this.committed : this.state, oldMap = snapshots.get(source).map;
    const snapshot = resumed?.snapshot ?? parseNext();
    const kept = resumed ? resumed.caret && { snapshot, caret: resumed.caret }
      : keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    const { doc, map } = kept?.snapshot ?? snapshot, { anchor, head, empty } = selection;
    const place = (pos, assoc) => {
      const offset = oldMap.toSource(pos, assoc);
      return kept?.caret ?? (offset == null ? null : map.toVisual(changes ? changes.mapPos(offset, assoc) : offset, assoc));
    };
    const nextAnchor = place(anchor, empty || anchor > head ? 1 : -1), nextHead = place(head, empty || head >= anchor ? 1 : -1);
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: [this.keys], selection: nextAnchor != null && nextHead != null
      ? TextSelection.between(doc.resolve(nextAnchor), doc.resolve(nextHead)) : Selection.near(doc.resolve(Math.min(selection.from, doc.content.size))) });
    this.committed = this.state;
    this.pending = [];
    if (resumed?.wait) this.dispatch(resumed.wait(this.state));
  }
  /** Enter beside an ordinary paragraph, as in container-blank.test.mjs. */
  enterAfter(text) {
    this.caret(this.find(text) + text.length);
    const session = this, view = { get state() { return session.state; }, dispatch: tr => session.dispatch(tr), composing: false };
    assert.equal(this.keys.props.handleKeyDown.call(this.keys, view, { key: "Enter" }), true);
  }
  /** Enter in the empty item at the caret, as in editor.js. */
  leave() {
    const { state, source, format } = this, { map } = this.snapshots.get(source), { $from } = state.selection;
    let lifted = null;
    assert.equal(liftListItem(item)(state, tr => { lifted = tr; }), true);
    const pos = lifted.selection.$from;
    if (format === "typst" && pos.depth > 1 && pos.node(-1).type.name === "container") {
      const leading = /^[ \t]+(?=[+-][ \t])/.exec($from.node(-2).firstChild.attrs.raw || "")?.[0];
      if (leading) lifted.setNodeMarkup(pos.before(), undefined, { ...pos.parent.attrs, leading });
    }
    const inSource = !blankParagraphAt(map, state.selection.head);
    if (inSource) lifted.setMeta("pendingParagraph", { action: "create", format });
    const plan = inSource && !this.pending.length
      ? leaveListPlan({ state, lifted, source, format, map, parse: (value, live) => this.toDoc(value, live) }) : null;
    if (plan) {
      this.dispatch(plan.removal);
      if (this.source === plan.source && !this.pending.length) return this.dispatch(plan.wait(this.state));
      this.pending = [];
      this.state = state;
    }
    this.dispatch(lifted);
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
  /** The caret goes to the first empty paragraph, here always the empty item. */
  toEmptyItem() {
    let at = null;
    this.state.doc.descendants((node, pos) => { if (at == null && node.type.name === "paragraph" && !node.content.size) at = pos + 1; });
    assert.notEqual(at, null, "missing an empty item");
    this.caret(at);
    assert.equal(this.state.selection.$from.node(-1).type.name, "list_item");
  }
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
  get items() {
    let count = 0;
    this.state.doc.descendants(node => { if (node.type === item) count++; });
    return count;
  }
  /** Whether the caret is in an empty paragraph that is not a list item. */
  get waits() {
    const { $from } = this.state.selection;
    return $from.parent.type.name === "paragraph" && !$from.parent.content.size && ($from.depth === 1 || $from.node(-1).type !== item);
  }
  get fresh() { return sameTextLayout(this.state.doc, schema.nodeFromJSON(parse(this.source, this.format))); }
}

const latex = (rows, environment = "itemize", options = "") => `\\begin{${environment}}${options}\n${rows.join("\n")}\n\\end{${environment}}`;
const empty = { markdown: "- One\n- Two\n- ", quarto: "- One\n- Two\n- ", typst: "- One\n- Two\n- ", latex: latex(["\\item One", "\\item Two", "\\item "]) };
const full = { markdown: "- One\n- Two", quarto: "- One\n- Two", typst: "- One\n- Two", latex: latex(["\\item One", "\\item Two"]) };
const formats = Object.keys(empty);
const page = list => `First\n\n${list}\n\nThird\n`;
// A LaTeX paragraph can start right after \end{...}.
const after = (format, text) => `${format === "latex" ? "\n" : "\n\n"}${text}`;
const crlf = text => text.replaceAll("\n", "\r\n");

// [name, format, source with the empty item, source without it, source with text typed after the list]
const leaves = [
  ...formats.flatMap(format => [
    ["a list", format, page(empty[format]), page(full[format]), text => page(full[format] + after(format, text))],
    ["CRLF line endings", format, crlf(page(empty[format])), crlf(page(full[format])), text => crlf(page(full[format] + after(format, text)))],
    ["no final line end", format, `Third\n\n${empty[format]}`, `Third\n\n${full[format]}`,
      text => `Third\n\n${full[format]}${["latex", "typst"].includes(format) ? "\n" : "\n\n"}${text}`],
  ]),
  ...["markdown", "quarto"].flatMap(format => [["1.", "2.", "3."], ["1.", "1.", "1."], ["4)", "5)", "6)"]].map(([a, b, c]) =>
    [`a list numbered ${a} ${b} ${c}`, format, page(`${a} One\n${b} Two\n${c} `), page(`${a} One\n${b} Two`), text => page(`${a} One\n${b} Two\n\n${text}`)])),
  ["a numbered list", "typst", page("+ One\n+ Two\n+ "), page("+ One\n+ Two"), text => page(`+ One\n+ Two\n\n${text}`)],
  ...["", "[start=3]"].map(options => {
    const rows = ["\\item One", "\\item Two"], list = latex(rows, "enumerate", options);
    return [`a numbered list ${options}`, "latex", page(latex([...rows, "\\item "], "enumerate", options)), page(list), text => page(`${list}\n${text}`)];
  }),
  ["a list with labels", "latex", page(latex(["\\item[A] One", "\\item[B] Two", "\\item "])), page(latex(["\\item[A] One", "\\item[B] Two"])),
    text => page(`${latex(["\\item[A] One", "\\item[B] Two"])}\n${text}`)],
  ["a list in a block", "typst", "#block[\n  - One\n  - Two\n  - \n]\n\nThird\n", "#block[\n  - One\n  - Two\n]\n\nThird\n",
    text => `#block[\n  - One\n  - Two\n  ${text}\n]\n\nThird\n`],
  ["a list in a proof", "latex", `\\begin{proof}\nText.\n${empty.latex}\n\\end{proof}\n\nThird\n`, `\\begin{proof}\nText.\n${full.latex}\n\\end{proof}\n\nThird\n`,
    text => `\\begin{proof}\nText.\n${full.latex}\n${text}\n\\end{proof}\n\nThird\n`],
  // Only the removal and an edit elsewhere are checked in a quote.
  ...["markdown", "quarto"].map(format => ["a list in a quote", format, "> - One\n> - Two\n> - \n> \n> Third\n", "> - One\n> - Two\n> \n> Third\n", null]),
];

for (const [name, format, source, without, written] of leaves) {
  const left = () => {
    const session = new Session(source, format);
    session.toEmptyItem();
    session.leave();
    assert.equal(session.source, without);
    assert.equal(session.items, 2);
    assert.equal(session.waits, true, "the caret waits in an empty paragraph after the list");
    return session;
  };

  test(`${format} ${name}: Enter takes the empty last item out of the source, as one change`, () => {
    const session = left();
    assert.equal(session.plans.length, 1);
    assert.equal(session.plans[0], true, "the change is its own undo step");
    session.setSource(source);
    assert.equal(session.items, 3, "undo brings the empty item back");
    assert.equal(session.state.selection.$from.node(-1).type.name, "list_item", "with the caret in it");
    assert.equal(session.state.selection.$from.parent.content.size, 0);
    assert.equal(session.fresh, true);
    session.toEmptyItem();
    session.leave();
    assert.equal(session.source, without);
  });

  if (written) test(`${format} ${name}: text typed after Enter is a paragraph after the list`, () => {
    const session = left();
    session.type("New", written);
    assert.equal(session.items, 2);
    assert.equal(session.state.selection.head, session.find("New") + 3);
    session.typeAfter("Third", "!", () => written("New").replace("Third", "Third!"));
    session.typeAfter("Two", "s", () => written("New").replace("Third", "Third!").replace("Two", "Twos"));
    assert.equal(session.fresh, true);
  });

  test(`${format} ${name}: an edit elsewhere is saved alone and undone first`, () => {
    const session = left();
    session.typeAfter("Third", "!?", typed => without.replace("Third", `Third${typed}`));
    assert.equal(session.items, 2, "the empty item does not come back");
    assert.equal(session.fresh, true, "the waiting paragraph is gone");
    assert.equal(session.state.selection.head, session.find("Third!?") + 7);
    session.setSource(without);
    assert.equal(session.items, 2);
    session.setSource(source);
    assert.equal(session.items, 3);
    const reopened = new Session(without, format);
    assert.equal(reopened.items, 2);
    reopened.typeAfter("Two", "s", () => without.replace("Two", "Twos"));
  });
}

// Here the source keeps the empty item until something is typed, as it did for every list before.
const stays = [
  ...formats.map(format => ["an empty item in the middle", format, page(empty[format].replace("Two", "").replace(/(- |\\item )(?=$|\n\\end)/, "$1Two"))]),
  ["a nested empty item", "markdown", page("- One\n  - Two\n  - ")],
  ["a list whose only item is empty", "markdown", page("- ")],
  ["a list whose only item is empty", "typst", page("+ ")],
  ["a list whose only item is empty", "latex", page(latex(["\\item "]))],
  ["a loose list", "markdown", page("- One\n\n- Two\n\n- ")],
  ["a loose list", "typst", page("- One\n\n- Two\n\n- ")],
  ["letters that would become prose", "markdown", page("a. One\nb. ")],
];
for (const [name, format, source] of stays) {
  test(`${format} ${name}: Enter changes only the view`, () => {
    const session = new Session(source, format), { items } = session;
    session.toEmptyItem();
    session.leave();
    assert.equal(session.source, source);
    assert.equal(session.plans.length, 0);
    assert.equal(session.state.selection.$from.parent.content.size, 0);
    session.typeAfter("Third", "!", () => source.replace("Third", "Third!"));
    assert.equal(session.items, items);
    assert.equal(session.fresh, true);
  });
}

for (const format of formats) {
  test(`${format}: when the host refuses the removal, Enter leaves the list in the view alone`, () => {
    for (const typed of [true, false]) {
      const session = new Session(page(empty[format]), format);
      session.toEmptyItem();
      session.refuse = true;
      session.leave();
      session.refuse = false;
      assert.equal(session.source, page(empty[format]));
      assert.equal(session.items, 2);
      assert.equal(session.waits, true, "the caret stays");
      if (typed) session.type("New", text => page(full[format] + after(format, text)));
      else session.typeAfter("Third", "!", () => page(empty[format]).replace("Third", "Third!"));
    }
  });

  test(`${format}: Backspace in the waiting paragraph makes it an item again`, () => {
    const session = new Session(page(empty[format]), format);
    session.toEmptyItem();
    session.leave();
    assert.equal(joinBackward(session.state, tr => session.dispatch(tr)), true);
    assert.equal(session.source, page(empty[format]));
    assert.equal(session.items, 3);
    session.typeAfter("Third", "!", () => page(empty[format]).replace("Third", "Third!"));
  });

  // As in blank-toolbar-browser.mjs.
  test(`${format}: Enter twice after the last item, an edit elsewhere and its undo leave the list as it was`, () => {
    const session = new Session(page(full[format]), format);
    session.caret(session.find("Two") + 3);
    assert.equal(splitItem(item)(session.state, tr => session.dispatch(tr)), true);
    assert.equal(session.source, page(empty[format]));
    session.leave();
    assert.equal(session.source, page(full[format]));
    session.typeAfter("Third", "!", () => page(full[format]).replace("Third", "Third!"));
    session.setSource(page(full[format]));
    assert.equal(session.items, 2);
    assert.equal(session.fresh, true);
  });
}

for (const format of ["markdown", "latex"]) for (const [ending, lines] of [["LF", text => text], ["CRLF", crlf]]) {
  const head = format === "latex" ? "\\section{Head}" : "# Head";
  const left = (source = page(empty[format])) => {
    const session = new Session(lines(source), format);
    session.toEmptyItem();
    session.leave();
    return session;
  };

  test(`${format} ${ending}: a remote edit keeps the paragraph that waits after a list`, () => {
    const first = format === "latex" ? "\\item One" : "- One", second = format === "latex" ? "\\item Two" : "- Two";
    const list = full[format];
    for (const [name, remote] of [
      ["below", page(list).replace("Third", "Third!")],
      ["above", page(list).replace("First", "Remote\n\nFirst")],
      ["in an item", page(list).replace("One", "One more")],
      ["at the end of the last item", page(list).replace("Two", "Two more")],
      ["a new last item", page(list).replace(second, `${second}\n${second.replace("Two", "Three")}`)],
      ["without the last item", page(list).replace(`${first}\n${second}`, first)],
    ]) {
      const listEnd = format === "latex" ? "\\end{itemize}" : /(?:- .*\n)+/.exec(remote)[0].trimEnd();
      const written = text => lines(remote.replace(listEnd, () => listEnd + after(format, text)));
      const session = left();
      session.setSource(lines(remote));
      assert.equal(session.source, lines(remote), name);
      assert.equal(session.waits, true, name);
      session.type("New", written);
      session.typeAfter("Third", "?", () => written("New").replace("Third", "Third?"));
      session.setSource(written("New"));
      session.setSource(lines(remote));
      assert.equal(session.fresh, true, name);

      const elsewhere = left();
      elsewhere.setSource(lines(remote));
      elsewhere.typeAfter("Third", "?", () => lines(remote).replace("Third", "Third?"));
      assert.equal(elsewhere.fresh, true, "the waiting paragraph is gone");
    }
  });

  test(`${format} ${ending}: a remote edit that removes the list leaves the paragraph in its place`, () => {
    for (const before of ["First", head]) {
      const body = text => lines(`${before}\n\n${text}Third\n`);
      const session = left(`${before}\n\n${empty[format]}\n\nThird\n`);
      session.setSource(body(""));
      assert.equal(session.items, 0);
      assert.equal(session.waits, true, before);
      session.type("New", text => body(`${text}\n\n`));
      session.typeAfter("Third", "!", () => body("New\n\n").replace("Third", "Third!"));
    }
  });

  test(`${format} ${ending}: undo after a remote edit brings the empty item back beside the paragraph`, () => {
    const session = left();
    session.setSource(lines(page(full[format]).replace("Third", "Third!")));
    const undone = lines(page(empty[format]).replace("Third", "Third!"));
    session.setSource(undone);
    assert.equal(session.items, 3);
    session.typeAfter("Third!", "?", () => undone.replace("Third!", "Third!?"));
    assert.equal(session.fresh, true);
  });

  test(`${format} ${ending}: a space typed first after a list waits for the first letter`, () => {
    const without = lines(page(full[format])), written = text => lines(page(full[format] + after(format, text)));
    const session = left();
    session.type("  ", () => without);
    assert.equal(session.waits, true);
    session.type("New", written);
    session.typeAfter("Third", "!", () => written("New").replace("Third", "Third!"));
    session.setSource(without);
    assert.equal(session.items, 2);

    const elsewhere = left();
    elsewhere.type(" ", () => without);
    elsewhere.typeAfter("Third", "!", () => without.replace("Third", "Third!"));
    assert.equal(elsewhere.fresh, true);
    elsewhere.setSource(without);
    elsewhere.typeAfter("Two", "s", () => without.replace("Two", "Twos"));

    const remote = left();
    remote.type(" ", () => without);
    remote.setSource(without.replace("Third", "Third!"));
    remote.type("New", text => written(text).replace("Third", "Third!"));
  });

  test(`${format} ${ending}: a space typed first after an ordinary Enter does not block other edits`, () => {
    const body = (text, third = "Third") => lines(`First\n\n${text}${third}\n`);
    for (const typed of [" ", " New"]) {
      const session = new Session(body(""), format);
      session.enterAfter("First");
      session.type(typed, text => body(`${text}\n\n`));
      session.typeAfter("Third", "!", () => body(`${typed}\n\n`, "Third!"));
      session.setSource(body(`${typed}\n\n`));
      session.typeAfter("First", "?", () => body(`${typed}\n\n`).replace("First", "First?"));
    }
    // A quote has no place for a blank paragraph, so there Enter waits for the first letter.
    const quote = (...texts) => lines(format === "latex" ? `\\begin{quote}\n${texts.join("\n\n")}\n\\end{quote}\n\nThird\n`
      : `${texts.map(text => `> ${text}`).join("\n>\n")}\n\nThird\n`);
    for (const letters of [true, false]) {
      const session = new Session(quote("First", "Second"), format);
      session.enterAfter("First");
      session.type(" ", () => quote("First", "Second"));
      if (letters) session.type("New", text => quote("First", text, "Second"));
      session.typeAfter("Third", "!", () => quote("First", ...(letters ? ["New"] : []), "Second").replace("Third", "Third!"));
    }
  });
}

for (const format of ["markdown", "latex"]) {
  const start = () => {
    const session = new Session(page(empty[format]), format);
    session.toEmptyItem();
    session.leave();
    return session;
  };
  const list = page(full[format]);

  test(`${format}: after a click elsewhere, a remote edit leaves the caret there and the paragraph goes`, () => {
    for (const [name, third, letter, first = "First"] of [
      ["before the caret", "Third", "Thaird", "Remote First"],
      ["at the caret", "ThXXird", "ThXXaird"],
      ["after the caret", "Third!", "Thaird!"],
    ]) {
      const session = start(), remote = text => list.replace("First", first).replace("Third", text);
      session.caret(session.find("Third") + 2);
      session.setSource(remote(third));
      assert.equal(session.fresh, true, name);
      assert.equal(session.pending.length, 0, name);
      session.type("a", () => remote(letter));
      session.typeAfter("One", "s", () => remote(letter).replace("One", "Ones"));
      assert.equal(session.items, 2);
    }
  });

  test(`${format}: after a click elsewhere, undo brings the empty item back and leaves the caret there`, () => {
    const session = start();
    session.caret(session.find("Third") + 2);
    session.setSource(page(empty[format]));
    assert.equal(session.items, 3);
    assert.equal(session.fresh, true);
    session.type("a", () => page(empty[format]).replace("Third", "Thaird"));
    session.typeAfter("First", "!", () => page(empty[format]).replace("Third", "Thaird").replace("First", "First!"));
  });

  test(`${format}: a remote edit keeps a selected range`, () => {
    for (const [end, text] of [["Third", "ne\nTwo\nTh"], [null, "ne\nTwo"]]) {
      const session = start(), from = session.find("One") + 1, waiting = session.state.selection.head;
      const to = end ? session.find(end) + 2 : waiting;
      session.dispatch(session.state.tr.setSelection(TextSelection.create(session.state.doc, from, to)));
      const remote = list.replace("First", "Remote First");
      session.setSource(remote);
      assert.equal(session.source, remote);
      assert.equal(session.fresh, true);
      const { selection, doc } = session.state;
      assert.equal(doc.textBetween(selection.from, selection.to, "\n"), text);
      session.typeAfter("Third", "!", () => remote.replace("Third", "Third!"));
      session.setSource(page(empty[format]));
      assert.equal(session.items, 3);
    }
  });
}

for (const format of formats) {
  for (const eol of ["\n", "\r\n"]) {
    test(`${format}: planner removes only the final empty item without serializing siblings ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
      const styled = format === "latex" ? String.raw`\textbf{Same \emph{words}}`
        : format === "typst" ? "*Same _words_*" : "**Same _words_**";
      const list = format === "latex"
        ? `\\begin{itemize}\n\\item ${styled}\n\\item ${styled}\n\\item \n\\end{itemize}`
        : `- ${styled}\n- ${styled}\n- `;
      const source = `${styled} before.\n\n${list}\n\n${styled} after.\n`.replaceAll("\n", eol);
      const doc = schema.nodeFromJSON(parse(source, format));
      let emptyPos = null;
      doc.descendants((node, position) => {
        if (node.type.name === "paragraph" && !node.content.size) emptyPos = position + 1;
      });
      assert.equal(Number.isInteger(emptyPos), true);
      const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, emptyPos) });
      const { $from } = state.selection, depth = $from.depth - 1;
      assert.equal($from.node(depth).type.name, "list_item");
      const owner = $from.node(depth - 1);
      assert.equal(owner.childCount, 3);
      const map = createPositionMap(doc, source, format);
      const transaction = state.tr.delete($from.before(depth), $from.after(depth)).setMeta("isolateUndo", true);
      transaction.setSelection(Selection.near(transaction.doc.resolve($from.before(depth)), -1));
      const after = state.apply(transaction);
      // Instance-local traps prove untouched siblings are not serialized. Both
      // documents share these nodes; no package prototype or global is changed.
      const siblings = [owner.child(0), owner.child(1), doc.firstChild, doc.lastChild];
      let serialized = 0;
      for (const sibling of siblings) Object.defineProperty(sibling, "toJSON", {
        configurable: true, value() { serialized++; throw new Error("Untouched sibling serialization"); },
      });
      let plan;
      try {
        plan = planTransaction({ before: state, after, source, format, map, transactions: [transaction] });
      } finally {
        for (const sibling of siblings) delete sibling.toJSON;
      }
      assert.equal(serialized, 0, "no retained list item or adjacent paragraph is serialized");
      assert.equal(plan.reason, undefined);
      const marker = format === "latex" ? "\\item " : "- ";
      const from = source.lastIndexOf(eol + marker);
      const expected = eol + marker;
      assert.equal(from >= 0, true);
      assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from, to: from + expected.length, expected, insert: "" }]),
        "one narrow guarded deletion owns only the last marker and its preceding line ending");
      assert.equal(plan.source, source.slice(0, from) + source.slice(from + expected.length),
        "identical styled siblings, inline delimiter bytes and line endings remain exact");
      assert.equal(sameTextLayout(after.doc, schema.nodeFromJSON(parse(plan.source, format))), true);
    });
  }
}
