import test from "node:test";
import assert from "node:assert/strict";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const itemType = schema.nodes.list_item;
const fixture = "- Fruit\n    - Apple\n    - Pear\n- Vegetable\n    - Carrot";

function load(source, format = "markdown") {
  return schema.nodeFromJSON(parse(source, format));
}
function textPositions(doc, needle) {
  const found = [];
  doc.descendants((node, pos) => { if (node.isText && node.text === needle) found.push(pos); });
  return found;
}
// Forces the renderer to rebuild the top block instead of returning its source.
function rerender(doc, format = "markdown") {
  const json = doc.toJSON();
  json.attrs.source = null;
  json.attrs.original = null;
  json.content[0].attrs = { ...json.content[0].attrs, raw: null };
  return serialize(json, format);
}
function edit(source, needle, index, replacement) {
  const doc = load(source);
  const pos = textPositions(doc, needle)[index];
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, pos, pos + needle.length);
  const after = before.apply(tr);
  const map = createPositionMap(doc, source, "markdown");
  return {
    mapped: planTransaction({ before, after, source, format: "markdown", map, transactions: [tr] }).source,
    serialized: serialize(after.doc.toJSON(), "markdown"),
  };
}
// Runs one editor command with the cursor at the start of `needle`.
function command(source, needle, run) {
  const doc = load(source);
  const pos = textPositions(doc, needle)[0];
  const before = EditorState.create({ schema, doc, selection: TextSelection.create(doc, pos) });
  let tr = null;
  assert.ok(run(before, next => { tr = next; }));
  const after = before.apply(tr);
  const map = createPositionMap(doc, source, "markdown");
  return {
    mapped: planTransaction({ before, after, source, format: "markdown", map, transactions: [tr] }).source,
    serialized: serialize(after.doc.toJSON(), "markdown"),
  };
}

test("the Markdown fixture nests lists and keeps markers out of paragraphs", () => {
  const doc = load(fixture);
  const outer = doc.firstChild;
  assert.equal(outer.type.name, "bullet_list");
  assert.equal(outer.childCount, 2);
  assert.equal(outer.child(0).child(1).childCount, 2);
  assert.equal(outer.child(1).child(1).childCount, 1);
  doc.descendants(node => { if (node.type.name === "paragraph") assert.doesNotMatch(node.textContent, /- /); });
  assert.equal(rerender(doc), fixture);
});

test("three levels, ordered outside bullets inside, and quarto keep their bytes", () => {
  const deep = "- a\n  - b\n    - c\n- d";
  assert.equal(rerender(load(deep)), deep);
  const mixed = "1. One\n   - inner\n   - more\n2. Two";
  assert.equal(load(mixed).firstChild.type.name, "ordered_list");
  assert.equal(load(mixed).firstChild.child(0).child(1).type.name, "bullet_list");
  assert.equal(rerender(load(mixed)), mixed);
  assert.equal(rerender(load(fixture, "quarto"), "quarto"), fixture);
});

test("two-space, four-space and tab indentation round trip", () => {
  for (const source of ["- A\n  - B", "- A\n    - B", "- A\n\t- B"]) {
    const doc = load(source);
    assert.equal(doc.firstChild.child(0).childCount, 2, source);
    assert.equal(rerender(doc), source);
  }
});

test("CRLF rows keep their line endings after a mapped edit", () => {
  const source = "- A\r\n  - B\r\n- C";
  const result = edit(source, "B", 0, "BB");
  assert.equal(result.mapped, "- A\r\n  - BB\r\n- C");
  assert.equal(result.serialized, "- A\r\n  - BB\r\n- C");
});

test("repeated identical items change only the edited occurrence", () => {
  const source = "- x\n  - x\n- x\n";
  const result = edit(source, "x", 1, "y");
  assert.equal(result.mapped, "- x\n  - y\n- x\n");
  assert.equal(result.serialized, "- x\n  - y\n- x\n");
});

test("inline emphasis in a nested item keeps its markers", () => {
  const source = "- A\n  - *b* c";
  const doc = load(source);
  const [pos] = textPositions(doc, "b");
  assert.equal(doc.nodeAt(pos).marks[0].type.name, "em");
  assert.equal(rerender(doc), source);
  assert.equal(edit(source, " c", 0, " d").mapped, "- A\n  - *b* d");
});

test("a flat list keeps the flat shape and maps its edits", () => {
  const source = "- A\n- B\n";
  const doc = load(source);
  assert.ok(doc.firstChild.content.content.every(item => item.childCount === 1));
  const result = edit(source, "B", 0, "C");
  assert.equal(result.mapped, "- A\n- C\n");
  assert.equal(result.serialized, "- A\n- C\n");
});

test("declines keep the literal paragraph and its source", () => {
  for (const source of ["- A\n  more text\n- B", "- A\n - B", "- A\n  - B\n  * C", "  - A\n  - B"]) {
    const doc = load(source);
    assert.equal(doc.firstChild.type.name, "paragraph", source);
    assert.equal(serialize(doc.toJSON(), "markdown"), source);
  }
});

test("sinking the second item nests it under the first", () => {
  const result = command("- A\n- B\n", "B", sinkListItem(itemType));
  assert.equal(result.mapped, "- A\n  - B\n");
  assert.equal(result.serialized, "- A\n  - B\n");
});

test("lifting a nested item makes it a top-level sibling", () => {
  const result = command("- A\n  - B\n", "B", liftListItem(itemType));
  assert.equal(result.mapped, "- A\n- B\n");
  assert.equal(result.serialized, "- A\n- B\n");
});

test("Enter at the end of a nested item adds a sibling that accepts typing", () => {
  const source = "- A\n  - B\n- C\n";
  const doc = load(source);
  const end = textPositions(doc, "B")[0] + 1;
  const before = EditorState.create({ schema, doc, selection: TextSelection.create(doc, end) });
  let tr = null;
  assert.ok(splitListItem(itemType)(before, next => { tr = next; }));
  const split = before.apply(tr);
  let empty = null;
  split.doc.descendants((node, pos) => { if (empty == null && node.type.name === "paragraph" && node.content.size === 0) empty = pos; });
  const typed = split.apply(split.tr.insertText("D", empty + 1));
  assert.equal(serialize(typed.doc.toJSON(), "markdown"), "- A\n  - B\n  - D\n- C\n");
});
