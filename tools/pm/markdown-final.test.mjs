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
/** The objects of the document in order: `(@x)` is an example, `@x` a citation. */
const atoms = doc => {
  const values = [];
  doc.descendants(node => {
    if (node.type.name === "raw_inline") values.push(node.attrs.value);
    if (node.type.name === "citation") values.push(node.attrs.raw);
  });
  return values.join("|");
};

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
  atom(value, nth = 1) { return this.find(node => node.type.name === "raw_inline" && node.attrs.value === value && !--nth); }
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
  rename(pos, value) { this.dispatch(this.state.tr.setNodeMarkup(pos, undefined, { ...this.state.doc.nodeAt(pos).attrs, value })); }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected, this.format)), "the view has the positions of a fresh parse");
  }
}

const endings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")]];
const EXAMPLES = "Before stays.\n\n(@good) This is a good example.\n\n(@) This example is numbered sequentially.\n\nAs (@good) illustrates, the examples continue.\n\nAfter stays.\n";

for (const format of ["markdown", "quarto"]) for (const [name, native] of endings) {
  test(`example markers are objects in editable paragraphs, ${format}, ${name}`, () => {
    const source = native(EXAMPLES), doc = docOf(source, format);
    assert.equal(types(doc), "paragraph paragraph paragraph paragraph paragraph");
    assert.equal(doc.child(1).textContent, " This is a good example.");
    assert.equal(doc.child(2).textContent, " This example is numbered sequentially.");
    assert.equal(atoms(doc), "(@good)|(@)|(@good)");
    assert.equal(serialize(parse(source, format), format), source);

    for (const text of ["This is a good example.", "This example is numbered sequentially.", "As", "illustrates, the examples continue."]) {
      const session = new Session(source, format), edited = source.replace(text, "Zebra");
      session.replace(text, "Zebra");
      session.check(edited);
      session.typeAfter("Zebra", "s");
      session.check(edited.replace("Zebra", "Zebras"));
      session.typeAfter("After stays", "!");
      session.check(edited.replace("Zebra", "Zebras").replace("After stays", "After stays!"));
    }
  });

  test(`a reference is deleted or gets another source, ${format}, ${name}`, () => {
    const source = native(EXAMPLES);
    const removed = new Session(source, format), pos = removed.atom("(@good)", 2);
    removed.dispatch(removed.state.tr.delete(pos, pos + 1));
    removed.check(source.replace("As (@good)", "As "));
    removed.typeAfter("Before stays", "!");
    removed.check(source.replace("As (@good)", "As ").replace("Before stays", "Before stays!"));

    // No item has the new label, so it reads as a citation.
    const renamed = new Session(source, format);
    renamed.rename(renamed.atom("(@good)", 2), "(@goodZq)");
    renamed.check(source.replace("As (@good)", "As (@goodZq)"));
    assert.equal(atoms(renamed.state.doc), "(@good)|(@)|@goodZq");
    renamed.typeAfter("Before stays", "!");
    renamed.check(source.replace("As (@good)", "As (@goodZq)").replace("Before stays", "Before stays!"));
  });

  test(`a marker is deleted or gets another source, ${format}, ${name}`, () => {
    const source = native(EXAMPLES);
    const renamed = new Session(source, format);
    renamed.rename(renamed.atom("(@good)"), "(@new)");
    renamed.check(source.replace("(@good) This", "(@new) This"));
    assert.equal(atoms(renamed.state.doc), "(@new)|(@)|@good");
    renamed.typeAfter("After stays", "!");
    renamed.check(source.replace("(@good) This", "(@new) This").replace("After stays", "After stays!"));

    // The view keeps the space that the marker leaves behind, so only the source is compared.
    const removed = new Session(source, format), pos = removed.atom("(@good)"), expected = source.replace("(@good) This", " This");
    removed.dispatch(removed.state.tr.delete(pos, pos + 1));
    assert.equal(removed.source, expected);
    assert.equal(atoms(removed.state.doc), "(@)|@good");
    removed.typeAfter("After stays", "!");
    assert.equal(removed.source, expected.replace("After stays", "After stays!"));
  });

  test(`Enter before and after a marker, and a join, ${format}, ${name}`, () => {
    const source = native(EXAMPLES);
    const before = new Session(source, format);
    before.dispatch(before.state.tr.split(before.atom("(@good)", 2)));
    before.check(source.replace("As (@good)", native("As\x20\n\n(@good)")));
    assert.equal(atoms(before.state.doc), "(@good)|(@)|(@good)");

    const after = new Session(source, format);
    after.dispatch(after.state.tr.split(after.text("This is a good")));
    after.check(source.replace("(@good) This", native("(@good)\x20\n\nThis")));
    assert.equal(atoms(after.state.doc), "(@good)|(@)|(@good)");
    after.typeAfter("After stays", "!");
    after.check(source.replace("(@good) This", native("(@good)\x20\n\nThis")).replace("After stays", "After stays!"));

    // In the middle of a line `(@)` is text.
    const joined = new Session(source, format);
    joined.dispatch(joined.state.tr.join(joined.atom("(@)") - 1));
    joined.check(source.replace(native("example.\n\n(@)"), "example.(@)"));
    assert.equal(atoms(joined.state.doc), "(@good)|(@good)");
  });
}

test("the words before a reference can be deleted and typed again", () => {
  const session = new Session(EXAMPLES);
  session.replace("As ", "");
  session.check(EXAMPLES.replace("As ", ""));
  assert.equal(atoms(session.state.doc), "(@good)|(@)|(@good)");
  session.caret(session.atom("(@good)", 2));
  session.type("See ");
  session.check(EXAMPLES.replace("As ", "See "));
});

test("a citation in parentheses is an object while it starts a paragraph", () => {
  const session = new Session("See (@smith) for it.\n");
  assert.equal(atoms(session.state.doc), "@smith");
  session.replace("See ", "");
  session.check("(@smith) for it.\n");
  assert.equal(atoms(session.state.doc), "(@smith)");
  session.typeAfter("for it", "!");
  session.check("(@smith) for it!.\n");
  session.caret(session.atom("(@smith)"));
  session.type("See ");
  session.check("See (@smith) for it!.\n");
  assert.equal(atoms(session.state.doc), "@smith");

  const split = new Session("See (@smith) for it.\n");
  split.dispatch(split.state.tr.split(split.text("See ") + 4));
  split.check("See\x20\n\n(@smith) for it.\n");
  assert.equal(atoms(split.state.doc), "(@smith)");
  split.typeAfter("for it", "!");
  split.check("See\x20\n\n(@smith) for it!.\n");
});

test("a typed marker without a label becomes an object", () => {
  const session = new Session("Before.\n\nOne\n");
  session.replace("One", "(");
  session.caret(session.text("(") + 1);
  session.type("@)");
  session.check("Before.\n\n(@)\n");
  assert.equal(atoms(session.state.doc), "(@)");
  session.dispatch(session.state.tr.insertText(" New one"));
  session.check("Before.\n\n(@) New one\n");
  session.typeAfter("Before", "!");
  session.check("Before!.\n\n(@) New one\n");
});

test("which markers and references are objects", () => {
  for (const [source, expected, values] of [
    ["As shown in\n(@b) the text.\n\nSee (@b).\n", "paragraph paragraph", "@b|@b"],
    ["As shown in\n(@fig-one) for it.\n", "paragraph", "@fig-one"],
    ["| A | B |\n|---|---|\n| (@smith2020) | x |\n", "table", "@smith2020"],
    ["# (@smith2020) in context\n", "heading", "@smith2020"],
    ["- One\n- (@a) Two\n\nSee (@a).\n", "bullet_list paragraph", "(@a)|(@a)"],
    ["See (@a).[^1]\n\n[^1]: (@a) One\n", "paragraph paragraph", "(@a)|(@a)"],
    ["See @good and (@good).\n", "paragraph", "@good|@good"],
    ["(@fig-one) shows it.\n", "paragraph", "(@fig-one)"],
    ["\\(@good) text.\n", "paragraph", "@good"],
    ["(@ good) text.\n", "paragraph", ""],
    ["See (@) here.\n", "paragraph", ""],
    ["(@a) One\nwrapped line\n\nSee (@a).\n", "paragraph paragraph", "(@a)|(@a)"],
    ["(@a) One\n(@b) Two\n\nSee @a, (@b) and (@c).\n", "paragraph paragraph", "(@a)|(@b)|@a|(@b)|@c"],
    ["> (@a) One\n\nSee (@a).\n", "blockquote paragraph", "(@a)|(@a)"],
    ["```\n(@x) code\n```\n\nSee (@x).\n", "raw_block paragraph", "@x"],
  ]) for (const format of ["markdown", "quarto"]) {
    const doc = docOf(source, format);
    assert.equal(types(doc), expected, `${format} ${source}`);
    assert.equal(atoms(doc), values, `${format} ${source}`);
    assert.equal(serialize(parse(source, format), format), source);
  }
});
