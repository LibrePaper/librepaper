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
const page = paragraph => `Before stays.\n\n${paragraph}\n\nAfter stays.\n`;
const replaceAtom = (session, value, next) => {
  const pos = session.atom(value);
  session.dispatch(session.state.tr.setNodeMarkup(pos, undefined, { ...session.state.doc.nodeAt(pos).attrs, value: next }));
};
const blocks = doc => Array.from({ length: doc.childCount }, (_, index) => doc.child(index).type.name).join(" ");

const LINK = "[{{< var title >}}](https://example.org/{{< var slug >}})";
const VIDEO = "{{< video https://youtu.be/VIDEO_ID\ntitle=\"Video title\"\nstart=\"30\"\naspect-ratio=\"16x9\"\nwidth=\"100%\"\n>}}";

for (const [name, native] of endings) {
  test(`a link whose text is a shortcode is one object, ${name}`, () => {
    const source = native(page(`See ${LINK}.`));
    assert.equal(atoms(docOf(source)), LINK);
    assert.equal(serialize(parse(source, format), format), source);

    const typed = new Session(source);
    typed.typeAfter("See", "xy");
    typed.check(native(page(`Seexy ${LINK}.`)));
    typed.caret(typed.atom(LINK) + 1);
    typed.type("z");
    typed.check(native(page(`Seexy ${LINK}z.`)));
    typed.typeAfter("After stays", "!");
    typed.check(native(page(`Seexy ${LINK}z.`).replace("After stays", "After stays!")));

    const edited = new Session(source), other = "[{{< var name >}}](https://example.org/about)";
    replaceAtom(edited, LINK, other);
    edited.check(native(page(`See ${other}.`)));
    edited.typeAfter("See", "x");
    edited.check(native(page(`Seex ${other}.`)));

    const removed = new Session(source);
    removed.remove(LINK);
    removed.check(native(page("See .")));
    removed.typeAfter("Before stays", "!");
    removed.check(native(page("See .").replace("Before stays", "Before stays!")));
  });

  test(`a shortcode with its options on several lines is one object, ${name}`, () => {
    const source = native(page(VIDEO)), video = native(VIDEO);
    assert.equal(blocks(docOf(source)), "paragraph paragraph paragraph");
    assert.equal(atoms(docOf(source)), video);
    assert.equal(serialize(parse(source, format), format), source);

    const typed = new Session(source);
    typed.caret(typed.atom(video));
    typed.type("x");
    typed.check(native(page(`x${VIDEO}`)));
    typed.caret(typed.atom(video) + 1);
    typed.type("y");
    typed.check(native(page(`x${VIDEO}y`)));
    typed.typeAfter("After stays", "!");
    typed.check(native(page(`x${VIDEO}y`).replace("After stays", "After stays!")));

    const edited = new Session(source), other = video.replace("Video title", "Other title");
    replaceAtom(edited, video, other);
    edited.check(source.replace("Video title", "Other title"));
    edited.typeAfter("Before stays", "!");
    edited.check(source.replace("Video title", "Other title").replace("Before stays", "Before stays!"));

    // The emptied paragraph stays in the view, so only the source is compared.
    const removed = new Session(source);
    removed.remove(video);
    assert.equal(removed.source, native(page("")));
    removed.typeAfter("Before stays", "!");
    assert.equal(removed.source, native(page("").replace("Before stays", "Before stays!")));
  });
}

test("literal link text stays editable beside shortcodes", () => {
  for (const address of ["https://example.org/a", "https://example.org/{{< var slug >}}"]) {
    const session = new Session(page(`See [the book](${address}) now.`));
    assert.equal(atoms(session.state.doc), "");
    session.typeAfter("the b", "x");
    session.check(page(`See [the bxook](${address}) now.`));
    session.typeAfter("See", "y");
    session.check(page(`Seey [the bxook](${address}) now.`));
  }
});

test("a link that keeps only its shortcode becomes one object", () => {
  const session = new Session(page("See [the {{< var title >}}](https://example.org)."));
  assert.equal(atoms(session.state.doc), "");
  session.typeAfter("the", "x");
  session.check(page("See [thex {{< var title >}}](https://example.org)."));
  const pos = session.find(node => node.isText && node.text.startsWith("thex "));
  session.dispatch(session.state.tr.delete(pos, pos + "thex ".length));
  const link = "[{{< var title >}}](https://example.org)";
  session.check(page(`See ${link}.`));
  assert.equal(atoms(session.state.doc), link);
  session.typeAfter("See", "x");
  session.check(page(`Seex ${link}.`));
});

test("the word beside a link's shortcode can be replaced letter by letter", () => {
  for (const spell of [word => `[{{< var title >}} ${word}](u)`, word => `[${word} {{< var title >}}](u)`]) {
    const before = spell("guide"), kept = before.replace("guide", ""), session = new Session(page(`See ${before}.`));
    session.caret(session.find(node => node.isText && node.text.includes("guide"), node => node.text.indexOf("guide") + "guide".length));
    for (let left = "guide".length - 1; left >= 0; left--) {
      // As the browser does, text typed next keeps the marks of the deleted letter.
      const { doc, selection: { head }, tr } = session.state, marks = doc.resolve(head - 1).marksAcross(doc.resolve(head));
      tr.delete(head - 1, head);
      if (marks) tr.ensureMarks(marks);
      session.dispatch(tr);
      session.check(page(`See ${before.replace("guide", "guide".slice(0, left))}.`));
    }
    assert.equal(session.source, page(`See ${kept}.`));
    assert.equal(atoms(session.state.doc), "");
    for (let size = 1; size <= "manual".length; size++) {
      session.type("manual"[size - 1]);
      session.check(page(`See ${before.replace("guide", "manual".slice(0, size))}.`));
    }
    session.typeAfter("After stays", "!");
    session.check(page(`See ${spell("manual")}.`).replace("After stays", "After stays!"));
  }
});

test("other links with shortcodes", () => {
  for (const [source, expected] of [
    ["[{{< var a >}} {{< var b >}}](u)\n", "[{{< var a >}} {{< var b >}}](u)"],
    ["[{{{< var a >}}}](u)\n", "[{{{< var a >}}}](u)"],
    ["[{{% var a %}}](u)\n", "[{{% var a %}}](u)"],
    ["[{{< var a >}}][ref]\n\n[ref]: https://example.org\n", "[{{< var a >}}][ref]"],
    ["[{{< var a >}} and {{< var b >}}](u)\n", ""],
    ["[{{< var a >}} ](u)\n", ""],
    ["[ {{< var a >}}](u)\n", ""],
    ["[{{< open](u)\n", ""],
  ]) {
    assert.equal(atoms(docOf(source)), expected, source);
    assert.equal(serialize(parse(source, format), format), source);
  }
});

test("shortcodes over several lines, and near misses", () => {
  const conditional = "::: {.content-visible when-format=\"html\"}\n\n{{< video a.mp4\nwidth=\"50%\"\n>}}\n\n:::\n";
  assert.equal(atoms(docOf(conditional)), "{{< video a.mp4\nwidth=\"50%\"\n>}}");
  assert.equal(serialize(parse(conditional, format), format), conditional);
  for (const [source, expected, kind = format] of [
    ["{{< video demo.mp4 title='Single quoted' aspect-ratio=4x3 >}}\n", "paragraph"],
    ["Watch {{< a\n>}} and {{< b\n>}} now.\n", "paragraph"],
    ["{{{< a\n>}}}\n", "paragraph"],
    ["{{< a\nb >}}\n", "paragraph"],
    ["{{< a\n>}}\n> quoted\n", "paragraph blockquote"],
    ["{{< open\n> quoted\n", "paragraph blockquote"],
    ["{{< open\n\n>}}\n", "paragraph blockquote"],
    ["{{< a >}}\n>}}\n", "paragraph blockquote"],
    ["`{{< a\n>}}`\n", "paragraph blockquote"],
    ["```\n{{< a\n>}}\n```\n", "raw_block"],
    ["{{< a\n>}}\n", "paragraph blockquote", "markdown"],
  ]) {
    assert.equal(blocks(docOf(source, kind)), expected, `${kind} ${source}`);
    assert.equal(serialize(parse(source, kind), kind), source);
  }
  assert.equal(atoms(docOf("Watch {{< a\n>}} and {{< b\n>}} now.\n")), "{{< a\n>}}|{{< b\n>}}");
});
