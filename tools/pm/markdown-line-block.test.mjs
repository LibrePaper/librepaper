import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, format, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) range = { from: pos + at, to: pos + at + target.length };
  });
  assert.ok(range, `line-block prose is editable: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format,
    map: createPositionMap(doc, source, format), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(parse(result.source, format), format), result.source);
  return result.source;
}

test("Pandoc line blocks keep their native pipe prefixes and expose each line", () => {
  const source = "Before stays.\n\n| The Lord of the Rings\n|   A poem for the ages\n| Your name here\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const lineBlock = doc.child(1);
  assert.equal(lineBlock.type.name, "paragraph");
  assert.equal(lineBlock.attrs.leading, "| ");
  assert.deepEqual(Array.from({ length: lineBlock.childCount }, (_, index) => lineBlock.child(index))
    .filter(node => node.type.name === "hard_break").map(node => node.attrs.raw), ["\n| ", "\n| "]);
  assert.equal(lineBlock.textContent, "The Lord of the Rings  A poem for the agesYour name here");
  assert.equal(edit(source, "markdown", "Lord of the Rings", "Fellowship of the Ring"), source.replace("Lord of the Rings", "Fellowship of the Ring"));
  assert.equal(edit(source, "markdown", "A poem for the ages", "A poem for all ages"), source.replace("A poem for the ages", "A poem for all ages"));
  assert.equal(edit(source, "markdown", "Your name here", "Your title here"), source.replace("Your name here", "Your title here"));
});

test("Quarto line blocks preserve CRLF separators and native bars while editing text", () => {
  const source = "| First line\r\n|   Second line\r\n| Third line\r\n";
  assert.equal(edit(source, "quarto", "Second line", "Updated line"), source.replace("Second line", "Updated line"));
});

test("pipe tables remain tables instead of line blocks", () => {
  const source = "| Item | Price |\n|------|------:|\n| Apple | 1.20 |\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(doc.child(0).type.name, "table");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});
