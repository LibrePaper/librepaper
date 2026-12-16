import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const fixtures = JSON.parse(readFileSync(new URL("../../tools/syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = fixtures.find(item => item.id === "typst.raw.block-fence");
const rawBlocks = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "raw_block") found.push({ node, pos }); });
  return found;
};
const locateText = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};
// Plan one edit against the source and return the new source text.
const planEdit = (source, build) => {
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const transaction = build(state.tr, doc);
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  });
  return result?.source;
};
const replaceText = (source, needle, replacement) => planEdit(source, (tr, doc) => {
  const at = locateText(doc, needle);
  return tr.insertText(replacement, at.from, at.to);
});

test("Typst fixture block fence is one raw_block atom with exact round trip", () => {
  const { source } = fixture;
  const doc = docFor(source);
  const blocks = rawBlocks(doc);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.attrs.value.trim(), fixture.example);
  doc.descendants(node => { if (node.isTextblock) assert.ok(!node.textContent.includes("`")); });
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("Deleting a Typst fence node keeps the surrounding paragraphs separated", () => {
  const source = fixture.source;
  const result = planEdit(source, (tr, doc) => tr.delete(rawBlocks(doc)[0].pos, rawBlocks(doc)[0].pos + rawBlocks(doc)[0].node.nodeSize));
  assert.equal(result, "Before stays.\n\nAfter stays.\n");
});

test("Editing a Typst fence source changes only its own bytes", () => {
  const source = fixture.source;
  const result = planEdit(source, (tr, doc) => {
    const { node, pos } = rawBlocks(doc)[0];
    return tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: node.attrs.value.replace("3.14", "6.28") });
  });
  assert.equal(result, source.replace("3.14 * r", "6.28 * r"));
});

test("Typst fence code that looks like markup stays one atom and the next paragraph stays editable", () => {
  const source = "Intro.\n\n```typst\n#let x = 1\n#if x > 0 [yes]\n= Not a heading\n$x$\n// note\nf(a, b\ng[c\n\nend\n```\n\nAfter paragraph.\n";
  const doc = docFor(source);
  const blocks = rawBlocks(doc);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.attrs.value.trim(), source.slice(source.indexOf("```typst"), source.indexOf("\n\nAfter")));
  assert.ok(!doc.content.content.some(node => node.type.name === "heading"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(replaceText(source, "After paragraph.", "Later paragraph."), source.replace("After paragraph.", "Later paragraph."));
});

test("A four-backtick Typst fence closes only on a run of four and keeps inner three-backtick lines", () => {
  const source = "````md\n```\ninner\n```\n````\n\nTail.\n";
  const blocks = rawBlocks(docFor(source));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.attrs.value.trim(), "````md\n```\ninner\n```\n````");
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
});

test("A label after the closing Typst fence stays inside the atom", () => {
  const source = "```python\nprint(1)\n``` <code-a>\n\nAfter label.\n";
  const blocks = rawBlocks(docFor(source));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.attrs.value.trim(), "```python\nprint(1)\n``` <code-a>");
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
});

test("Prose directly above and below a Typst fence keeps its line separation on delete", () => {
  const source = "Above line.\n```python\nprint(1)\n```\nBelow line.\n";
  const blocks = rawBlocks(docFor(source));
  assert.equal(blocks.length, 1);
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  const result = planEdit(source, (tr, doc) => tr.delete(rawBlocks(doc)[0].pos, rawBlocks(doc)[0].pos + rawBlocks(doc)[0].node.nodeSize));
  assert.equal(result, "Above line.\n\nBelow line.\n");
});

test("Deleting only the second of two identical Typst fences keeps the first", () => {
  const source = "```\nx\n```\n\n```\nx\n```\n\nEnd.\n";
  const blocks = rawBlocks(docFor(source));
  assert.equal(blocks.length, 2);
  const result = planEdit(source, (tr, doc) => {
    const second = rawBlocks(doc)[1];
    return tr.delete(second.pos, second.pos + second.node.nodeSize);
  });
  assert.equal(result, "```\nx\n```\n\nEnd.\n");
});

test("CRLF Typst fences round trip and delete without losing line endings", () => {
  const source = "Before.\r\n\r\n```python\r\nprint(1)\r\n```\r\n\r\nAfter.\r\n";
  const blocks = rawBlocks(docFor(source));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.attrs.value.trim(), "```python\r\nprint(1)\r\n```");
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  const result = planEdit(source, (tr, doc) => tr.delete(rawBlocks(doc)[0].pos, rawBlocks(doc)[0].pos + rawBlocks(doc)[0].node.nodeSize));
  assert.equal(result, "Before.\r\n\r\nAfter.\r\n");
});

test("Unclosed, indented and single-line inline Typst raw do not become raw_block", () => {
  const sources = [
    "Intro.\n\n```python\nprint(1)\n\nMore prose.\n",
    "Intro.\n\n  ```python\n  print(1)\n  ```\n\nAfter.\n",
    "Line ```code``` inline.\n\n```one line``` and more.\n",
  ];
  for (const source of sources) {
    assert.equal(rawBlocks(docFor(source)).length, 0, source);
    assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  }
});
