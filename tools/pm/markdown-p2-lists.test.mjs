import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { splitListItem } from "prosemirror-schema-list";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, format, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + needle.length };
    }
  });
  assert.ok(range, `editable text exists: ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const after = before.apply(transaction);
  const result = planTransaction({ before, after, source, format, map: createPositionMap(doc, source, format), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

for (const format of ["markdown", "quarto"]) {
  test(`${format} preserves letter, Roman and automatic hash list markers`, () => {
    const examples = [
      { source: "a. First item\nb. Second item\nc. Third item\n", type: "a" },
      { source: "i. First point\nii. Second point\niii. Third point\n", type: "i" },
      { source: "#. Numbered by the writer\n#. Also numbered by the writer\n#. Third item\n", type: null },
      { source: "I.  Upper case roman\nII.  Second upper case roman\n", type: "I" },
    ];
    for (const { source, type } of examples) {
      const doc = schema.nodeFromJSON(parse(source, format));
      const list = doc.child(0);
      assert.equal(list.type.name, "ordered_list");
      assert.equal(list.childCount, source.trimEnd().split("\n").length);
      assert.equal(serialize(doc.toJSON(), format), source);
      const dom = schema.nodes.ordered_list.spec.toDOM(list);
      assert.equal(dom[1].type ?? null, type);
    }
  });

  test(`${format} keeps sentence initials and abbreviations in paragraphs`, () => {
    for (const source of [
      "a. A sentence begins with a lowercase initial.\nThis continues the same paragraph.\n",
      "Dr. Smith studies rainfall.\nThe second sentence remains in the paragraph.\n",
      "a.\n",
    ]) {
      const doc = schema.nodeFromJSON(parse(source, format));
      assert.equal(doc.childCount, 1);
      assert.equal(doc.child(0).type.name, "paragraph");
      assert.equal(serialize(doc.toJSON(), format), source);
    }
  });

  test(`${format} edits preserve letter and Roman list source markers`, () => {
    const letters = "a. First item\nb. Second item\nc. Third item\n";
    const roman = "i. First point\nii. Second point\niii. Third point\n";
    assert.equal(editText(letters, format, "First item", "First entry"), letters.replace("First item", "First entry"));
    assert.equal(editText(roman, format, "Second point", "Next point"), roman.replace("Second point", "Next point"));
  });
}

test("a list item can contain an editable pipe table", () => {
  const source = "- Item with a table:\n\n  | Key | Value |\n  |-----|-------|\n  | a   | 1     |\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const list = doc.child(0);
  assert.equal(list.type.name, "bullet_list");
  assert.equal(list.childCount, 1);
  assert.equal(list.child(0).childCount, 2);
  assert.equal(list.child(0).child(1).type.name, "table");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(editText(source, "markdown", "Key", "Field"), source.replace("Key", "Field"));
});

test("Enter continues letter, Roman and automatic ordered list markers", () => {
  for (const [format, source, expected] of [
    ["markdown", "a. First item\nb. Second item\n", "c. "],
    ["markdown", "i. First point\nii. Second point\n", "iii. "],
    ["quarto", "#. First item\n#. Second item\n", "#. "],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    let end = null;
    doc.descendants((node, pos) => {
      if (node.isText && ["Second item", "Second point"].includes(node.text)) end = pos + node.nodeSize;
    });
    assert.ok(end);
    const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, end) });
    let transaction = null;
    assert.equal(splitListItem(schema.nodes.list_item)(state, tr => { transaction = tr; }), true);
    const result = serialize(state.apply(transaction).doc.toJSON(), format);
    assert.equal(result, source + expected + "\n");
    const restored = schema.nodeFromJSON(parse(result, format));
    assert.equal(restored.childCount, 1);
    assert.equal(restored.firstChild.childCount, 3);
    assert.equal(restored.firstChild.lastChild.textContent, "");
  }
});
