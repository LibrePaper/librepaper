import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, fillsBlankList, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docOf = (source, format = "markdown") => schema.nodeFromJSON(parse(source, format));
/** Every node with its position and its text or native value. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
};
const types = doc => Array.from({ length: doc.childCount }, (_, index) => doc.child(index).type.name).join(" ");

/** The editor's state and steps, in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit. */
class Session {
  constructor(source, format = "markdown") {
    Object.assign(this, { source, format, committed: null });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        exposeBlankParagraphs(json, value === this.source ? this.committed?.doc : null);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
    this.committed = this.state;
  }
  dispatch(transaction) {
    const { source, committed, format } = this, { state, transactions } = this.state.applyTransaction(transaction);
    this.state = state;
    if (!transactions.some(tr => tr.docChanged)) {
      this.committed = state;
      return;
    }
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    Object.assign(this, { source: plan.source, committed: state });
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
    transaction.setSelection(Selection.near(transaction.doc.resolve(head ?? Math.min(selection.from, transaction.doc.content.size))));
    this.state = state.apply(transaction.setMeta("addToHistory", false));
    this.committed = this.state;
  }
  find(matches, offset = () => 0) {
    let found = null;
    this.state.doc.descendants((node, pos) => { if (found == null && matches(node)) found = pos + offset(node); });
    assert.notEqual(found, null);
    return found;
  }
  text(value) { return this.find(node => node.isText && node.text.includes(value), node => node.text.indexOf(value)); }
  caret(pos) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos))); }
  type(text) { for (const character of text) this.dispatch(this.state.tr.insertText(character)); }
  typeAfter(text, inserted) {
    this.caret(this.text(text) + text.length);
    this.type(inserted);
  }
  replace(text, inserted) {
    const pos = this.text(text);
    this.dispatch(inserted ? this.state.tr.insertText(inserted, pos, pos + text.length) : this.state.tr.delete(pos, pos + text.length));
  }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected, this.format)), "the view has the positions of a fresh parse");
  }
}

const endings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")]];

for (const format of ["markdown", "quarto"]) for (const [name, native] of endings) {
  test(`a metadata block later in the document is one object, ${format}, ${name}`, () => {
    const block = native("---\ntitle: Second section\n..."), gap = native("\n\n");
    const source = native(`Before stays.\n\nFirst paragraph of the document.\n\n${"---\ntitle: Second section\n..."}\n\nText after the metadata block.\n\nAfter stays.\n`);
    const doc = docOf(source, format);
    assert.equal(types(doc), "paragraph paragraph raw_block paragraph paragraph");
    assert.equal(doc.child(2).attrs.value, block + gap);
    assert.equal(serialize(parse(source, format), format), source);

    for (const text of ["First paragraph of the document.", "Text after the metadata block."]) {
      const session = new Session(source, format);
      session.replace(text, "Zebra");
      session.check(source.replace(text, "Zebra"));
      session.typeAfter("After stays", "!");
      session.check(source.replace(text, "Zebra").replace("After stays", "After stays!"));
    }

    const isBlock = node => node.type.name === "raw_block";
    const edited = new Session(source, format), pos = edited.find(isBlock), node = edited.state.doc.nodeAt(pos);
    edited.dispatch(edited.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: node.attrs.value.replace("Second", "Third") }));
    edited.check(source.replace("Second", "Third"));

    const removed = new Session(source, format), from = removed.find(isBlock);
    removed.dispatch(removed.state.tr.delete(from, from + removed.state.doc.nodeAt(from).nodeSize));
    removed.check(source.replace(block + gap, ""));
    removed.typeAfter("Text after", "!");
    removed.check(source.replace(block + gap, "").replace("Text after", "Text after!"));
  });
}

for (const [name, native] of endings) test(`an edit that completes a metadata block shows it as one object, ${name}`, () => {
  const complete = (source, edit, expected, expectedTypes) => {
    const session = new Session(native(source));
    edit(session);
    session.check(native(expected));
    assert.equal(types(session.state.doc), expectedTypes);
    return session;
  };
  for (const [source, edit, expected] of [
    ["Text.\n\n---\nNote x\n---\n\nAfter.\n", session => session.typeAfter("Note", ":"), "Text.\n\n---\nNote: x\n---\n\nAfter.\n"],
    ["Text.\n\n---\nkey: value\nprose\n---\n\nAfter.\n", session => session.replace("prose", ""), "Text.\n\n---\nkey: value\n\n---\n\nAfter.\n"],
    ["Text.\n\nIntro\n---\nkey: value\n---\n\nAfter.\n", session => session.replace("Intro", ""), "Text.\n\n\n---\nkey: value\n---\n\nAfter.\n"],
  ]) {
    const session = complete(source, edit, expected, "paragraph raw_block paragraph");
    session.typeAfter("After", "!");
    session.check(native(expected.replace("After", "After!")));
  }

  const div = "::: {.note}\nText.\n\n---\nNote x\n---\n:::\n\nAfter.\n", divided = div.replace("Note", "Note:");
  const inside = complete(div, session => session.typeAfter("Note", ":"), divided, "container paragraph");
  assert.equal(types(inside.state.doc.firstChild), "paragraph raw_block");
  inside.typeAfter("After", "!");
  inside.check(native(divided.replace("After", "After!")));

  const last = complete("Text.\n\n---\nNote x\n---", session => session.typeAfter("Note", ":"), "Text.\n\n---\nNote: x\n---", "paragraph raw_block");
  last.typeAfter("Text", "!");
  last.check(native("Text!.\n\n---\nNote: x\n---"));
});

test("rules, underlined titles and prose between rules are no metadata block", () => {
  for (const [source, expected] of [
    ["Text.\n\n---\n\nMore.\n", "paragraph raw_block paragraph"],
    ["Title\n---\n\nText.\n", "heading paragraph"],
    ["Title\n---\nkey: value\n---\n", "paragraph"],
    ["Text.\n\n---\nSome prose here.\n---\n", "paragraph paragraph"],
    ["Text.\n\n---\nkey: value\nprose\n---\n", "paragraph paragraph"],
    ["Text.\n\n---\n\nkey: value\n\n---\n", "paragraph raw_block paragraph raw_block"],
    ["Text.\n\n---\nkey: value\n\nMore.\n", "paragraph paragraph paragraph"],
    ["| a | b |\n|---|---|\n| 1 | 2 |\n", "table"],
    ["```\n---\nkey: value\n---\n```\n", "raw_block"],
    ["Text.\n\n---\n# note\nauthors:\n- A\n- B\n\nabstract: |\n  One\n\n  Two\n---\n\nEnd.\n", "paragraph raw_block paragraph"],
  ]) for (const format of ["markdown", "quarto"]) {
    assert.equal(types(docOf(source, format)), expected, `${format} ${source}`);
    assert.equal(serialize(parse(source, format), format), source);
  }
});

test("an emoji shortcode is text, because Pandoc's Markdown prints it as typed", () => {
  const source = "Ship it :rocket: and celebrate :tada:.\n", session = new Session(source);
  assert.equal(session.state.doc.textContent, "Ship it :rocket: and celebrate :tada:.");
  session.typeAfter("Ship it", "!");
  session.check(source.replace("Ship it", "Ship it!"));
});
