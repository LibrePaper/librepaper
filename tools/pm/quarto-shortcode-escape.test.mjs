import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { exposeBlankParagraphs, keepBlankParagraph } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, fillsBlankList, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const { ChangeSet } = createRequire(new URL("../../web/package.json", import.meta.url))("@codemirror/state");

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "quarto";
const docOf = (source, kind = format) => schema.nodeFromJSON(parse(source, kind));
/** Every node with its position and its text or native value. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
};
const atoms = doc => {
  const values = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") values.push(node.attrs.value); });
  return values.join("|");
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

/** The editor's state and steps, in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit, setSource. No table and no Enter here. */
class Session {
  constructor(source) {
    Object.assign(this, { source, committed: null });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        exposeBlankParagraphs(json, value === this.source ? this.committed?.doc : null);
        return schema.nodeFromJSON(exposeTrailing(json));
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.plugins = [paragraphKeys({ format })];
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: this.plugins });
    this.committed = this.state;
  }
  dispatch(transaction) {
    const { source, committed } = this, { state, transactions } = this.state.applyTransaction(transaction);
    this.state = state;
    if (!transactions.some(tr => tr.docChanged)) {
      this.committed = state;
      return;
    }
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, "the host refuses two changes at one place");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    Object.assign(this, { source: plan.source, committed: state });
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
    const { source, snapshots } = this, { selection } = this.state;
    const changes = ChangeSet.of(sourceChangeBetween(source, next).map(({ from, to, insert }) => ({ from, to, insert })), source.length);
    const oldMap = snapshots.get(source).map, snapshot = snapshots.get(next);
    const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: next, changes, format });
    const { doc, map } = kept?.snapshot ?? snapshot, offset = oldMap.toSource(selection.head, 1);
    const head = kept?.caret ?? (offset == null ? null : map.toVisual(changes.mapPos(offset, 1), 1));
    this.source = next;
    this.state = EditorState.create({ schema, doc, plugins: this.plugins, selection: Selection.near(doc.resolve(head ?? 0)) });
    this.committed = this.state;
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
const ESCAPED = "{{{< include file.qmd >}}}";
const escapedPage = (object, before = "", after = "") =>
  `Before stays.\n\nTo include a file, write ${before}${object}${after}.\n\nAfter stays.\n`;

for (const [name, native] of endings) {
  test(`an escaped shortcode is one object, ${name}`, () => {
    const source = native(escapedPage(ESCAPED));
    assert.equal(atoms(docOf(source)), ESCAPED);
    assert.equal(serialize(parse(source, format), format), source);

    const typed = new Session(source);
    typed.caret(typed.atom(ESCAPED));
    typed.type("x");
    typed.check(native(escapedPage(ESCAPED, "x")));
    typed.caret(typed.atom(ESCAPED) + 1);
    typed.type("y");
    typed.check(native(escapedPage(ESCAPED, "x", "y")));

    const edited = new Session(source), pos = edited.atom(ESCAPED), other = "{{{< include other.qmd >}}}";
    edited.dispatch(edited.state.tr.setNodeMarkup(pos, undefined, { ...edited.state.doc.nodeAt(pos).attrs, value: other }));
    edited.check(native(escapedPage(other)));

    const removed = new Session(source);
    removed.remove(ESCAPED);
    removed.check(native(escapedPage("")));
    removed.typeAfter("Before stays", "!");
    removed.check(native(escapedPage("").replace("Before stays", "Before stays!")));
    removed.setSource(source);
    removed.check(source);
    removed.typeAfter("After stays", "!");
    removed.check(native(escapedPage(ESCAPED).replace("After stays", "After stays!")));
  });
}

test("an escaped shortcode alone in a paragraph", () => {
  const source = "{{{< meta title >}}}\n", doc = docOf(source);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.type.name, "paragraph");
  assert.equal(doc.firstChild.childCount, 1);
  assert.equal(atoms(doc), "{{{< meta title >}}}");
  assert.equal(serialize(parse(source, format), format), source);
});

test("shortcodes side by side, and near misses", () => {
  for (const [source, expected] of [
    ["A {{{< a >}}} b {{< c >}} d.\n", "{{{< a >}}}|{{< c >}}"],
    ["A {{< c >}} b {{{< a >}}} d.\n", "{{< c >}}|{{{< a >}}}"],
    ["{{{< a >}}}{{{< b >}}}\n", "{{{< a >}}}|{{{< b >}}}"],
    ["{{{< a >}} then {{{< b >}}}\n", "{{< a >}}|{{{< b >}}}"],
    ["{{{< a >}} end.\n", "{{< a >}}"],
    ["{{{< open here.\n", ""],
    ["\\{{{< a >}}}\n", "{{< a >}}"],
    ["{{< a >}} and {{% b %}}\n", "{{< a >}}|{{% b %}}"],
    ["{{{% b %}}}\n", "{{% b %}}"],
    ["`{{{< a >}}}`\n", "`{{{< a >}}}`"],
    ["$a {{{< b >}}} c$\n", ""],
  ]) {
    for (const kind of ["quarto", "markdown"]) {
      assert.equal(atoms(docOf(source, kind)), expected, `${kind} ${source}`);
      assert.equal(serialize(parse(source, kind), kind), source);
    }
  }
  assert.equal(docOf("{{{< open here.\n").textContent, "{{{< open here.");
});
