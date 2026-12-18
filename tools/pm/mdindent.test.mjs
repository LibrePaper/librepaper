import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function docFor(source, format) {
  return schema.nodeFromJSON(parse(source, format));
}

function editText(doc, needle, replacement) {
  let from;
  doc.descendants((node, position) => {
    if (!node.isText || from !== undefined) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) from = position + offset;
  });
  assert.notEqual(from, undefined, `missing editable text: ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, doc.resolve(from + 1).marks()));
  return tr.doc;
}

test("Markdown and Quarto indented code blocks stay literal and preserve source", () => {
  const fixtures = [
    ["markdown", "Before stays.\n\nParagraph before the code.\n\n    indented code line one\n    indented code line two\n\nParagraph after the code.\n\nAfter stays.\n"],
    ["quarto", "---\ntitle: Indented code\n---\n\nBefore stays.\n\n    first code line\n    <!-- literal comment -->\n\nParagraph after the code.\n"],
  ];
  for (const [format, source] of fixtures) {
    const doc = docFor(source, format);
    const code = [];
    doc.descendants(node => { if (node.type.name === "raw_block" && /^(?: {4}|\t)/.test(node.attrs.value)) code.push(node.attrs.value); });
    assert.equal(code.length, 1, `${format} should project one indented code block`);
    assert(code[0].includes(format === "markdown" ? "    indented code line two" : "    <!-- literal comment -->"));
    assert.equal(serialize(doc.toJSON(), format), source);

    const changed = editText(doc, "Before", "Earlier");
    const expected = source.replace("Before", "Earlier");
    assert.equal(serialize(changed.toJSON(), format), expected);
    const reparsed = docFor(expected, format);
    assert.equal(serialize(reparsed.toJSON(), format), expected);
    const reparsedCode = [];
    reparsed.descendants(node => { if (node.type.name === "raw_block" && /^(?: {4}|\t)/.test(node.attrs.value)) reparsedCode.push(node.attrs.value); });
    assert.deepEqual(reparsedCode, code);
  }
});

test("indented list and footnote continuation lines are not promoted to code blocks", () => {
  const source = "- list item\n\n    continued list paragraph\n\nA reference[^note].\n\n[^note]: footnote text\n    continued footnote text\n";
  const doc = docFor(source, "markdown");
  const indentedRaw = [];
  doc.descendants(node => {
    if (node.type.name === "raw_block" && /^(?: {4}|\t)/.test(node.attrs.value)) indentedRaw.push(node.attrs.value);
  });
  assert.deepEqual(indentedRaw, []);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(serialize(editText(doc, "list item", "list entry").toJSON(), "markdown"), source.replace("list item", "list entry"));
});

test("code comments and link-looking code stay literal, while whitespace-only rows do not open code", () => {
  const source = "A paragraph.\n\n    <!-- keep this literal -->\n    [key]: /not-a-definition\n\n[key]\n\n    \nAfter the indented blank row.\n";
  const projected = projectComments(source, "markdown");
  assert.equal(projected.text, source, "HTML comments inside indented code must not be hidden");
  assert.deepEqual(projected.spans, []);

  const doc = docFor(source, "markdown");
  const rawBlocks = [];
  doc.descendants(node => { if (node.type.name === "raw_block") rawBlocks.push(node.attrs.value); });
  assert.equal(rawBlocks.length, 1, "the whitespace-only indented row is not a second code block");
  assert(rawBlocks[0].includes("[key]: /not-a-definition"));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const keyText = [];
  doc.descendants(node => { if (node.isText) keyText.push(node.text); });
  assert(keyText.includes("[key]"), "a definition-looking code line must not resolve the later shortcut reference");
});
