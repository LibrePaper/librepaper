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
  assert.ok(range, `editable text exists: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format,
    map: createPositionMap(doc, source, format), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(parse(result.source, format), format), result.source);
  return result.source;
}

const examples = [
  ["tilde markers and multiple items", "markdown", "Before stays.\n\nTerm\n~   A definition introduced by a tilde.\n\nAnother term\n~   Its definition.\n\nAfter stays.\n", "A definition introduced", "A tilde definition"],
  ["multiple definitions for one term", "markdown", "Before stays.\n\nTerm\n:   First definition.\n\n:   Second definition for the same term.\n\nAfter stays.\n", "Second definition", "Another definition"],
  ["blank line before definition", "markdown", "Before stays.\n\nTerm\n\n:   Definition that follows a blank line.\n\nAfter stays.\n", "follows a blank line", "comes after a blank line"],
  ["multi paragraph definition and nested bullet prose", "markdown", "Before stays.\n\nTerm\n:   The first paragraph of the definition.\n\n    A second paragraph, indented four spaces.\n\n    - a nested item\n    - another nested item\n\nAfter stays.\n", "indented four spaces", "with four spaces"],
];

for (const [name, format, source, target, replacement] of examples) {
  test(`description list ${name} round trips and edits mapped prose`, () => {
    const doc = schema.nodeFromJSON(parse(source, format));
    let list = null;
    doc.descendants(node => { if (!list && node.type.name === "container" && node.attrs.environment === "markdown-description-list") list = node; });
    assert.ok(list);
    assert.equal(serialize(doc.toJSON(), format), source);
    const edited = edit(source, format, target, replacement);
    assert.equal(edited, source.replace(target, replacement));
    assert.ok(edited.startsWith("Before stays.\n\n"));
    assert.ok(edited.endsWith("\n\nAfter stays.\n"));
  });
}

test("description list nested bullets remain visible while their native markers stay hidden", () => {
  const source = "Term\n:   Definition.\n\n    - a nested item\n    - another nested item\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const list = doc.child(0);
  assert.equal(list.attrs.environment, "markdown-description-list");
  const rows = [];
  list.descendants(node => { if (node.type.name === "paragraph" && node.attrs.listKind === "description-list-item") rows.push(node); });
  assert.deepEqual(rows.map(node => node.textContent), ["a nested item", "another nested item"]);
  assert.equal(rows[0].attrs.listMarker, "- ");
  assert.equal(edit(source, "markdown", "another nested item", "a final nested item"), source.replace("another nested item", "a final nested item"));
});

test("description-list grouping does not split fenced code, display math, or a native div", () => {
  const code = "```text\nTerm\n:   code sample\n```\n";
  const codeDoc = schema.nodeFromJSON(parse(code, "markdown"));
  assert.equal(codeDoc.child(0).type.name, "raw_block");
  assert.equal(serialize(codeDoc.toJSON(), "markdown"), code);

  const math = "$$\nTerm\n:   x + y\n$$\n";
  const mathDoc = schema.nodeFromJSON(parse(math, "markdown"));
  assert.equal(mathDoc.child(0).type.name, "math_display");
  assert.equal(serialize(mathDoc.toJSON(), "markdown"), math);

  const div = "::: {.columns}\nTerm\n:   text inside a div\n:::\n";
  const divDoc = schema.nodeFromJSON(parse(div, "markdown"));
  assert.equal(divDoc.child(0).attrs.environment, "markdown-div");
  assert.equal(serialize(divDoc.toJSON(), "markdown"), div);
});

test("a colon caption after a pipe table is not grouped as a definition list", () => {
  for (const caption of [": Prices in dollars for each fruit.", ": Prices in dollars. {#tbl-prices .wide}"]) {
    const source = `| Item   | Price |\n|--------|------:|\n| Apple  |  1.20 |\n\n${caption}\n`;
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    const tableCount = [];
    const descriptionLists = [];
    doc.descendants(node => {
      if (node.type.name === "table") tableCount.push(node);
      if (node.type.name === "container" && node.attrs.environment === "markdown-description-list") descriptionLists.push(node);
    });
    assert.equal(tableCount.length, 1);
    assert.equal(descriptionLists.length, 0);
    assert.equal(serialize(doc.toJSON(), "markdown"), source);
  }
});
