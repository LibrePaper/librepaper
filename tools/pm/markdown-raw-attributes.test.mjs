import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const cases = [
  {
    name: "HTML raw attribute",
    format: "markdown",
    source: "Before stays.\n\nInsert the marker `<mark>x</mark>`{=html} here.\n\nAfter stays.\n",
    raw: "`<mark>x</mark>`{=html}",
    edited: "`<strong>y</strong>`{=html}",
  },
  {
    name: "LaTeX raw attribute",
    format: "markdown",
    source: "Before stays.\n\nAdd a gap `\\hspace{1em}`{=latex} between words.\n\nAfter stays.\n",
    raw: "`\\hspace{1em}`{=latex}",
    edited: "`\\hspace{2em}`{=latex}",
  },
  {
    name: "Typst raw attribute",
    format: "markdown",
    source: "Before stays.\n\nInsert a Typst function `#emph[note]`{=typst} into the line.\n\nAfter stays.\n",
    raw: "`#emph[note]`{=typst}",
    edited: "`#strong[notice]`{=typst}",
  },
  {
    name: "Quarto LaTeX raw attribute",
    format: "quarto",
    source: "Before stays.\n\nLine one.`\\newline{}`{=latex} Line two.\n\nAfter stays.\n",
    raw: "`\\newline{}`{=latex}",
    edited: "`\\quad{}`{=latex}",
  },
];

function objectIn(source, format, raw) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.type.name === "raw_inline" && node.attrs.value === raw) found = { node, pos };
  });
  assert.ok(found, `raw inline source is one object: ${raw}`);
  return { doc, ...found };
}

for (const item of cases) {
  test(`${item.name} stays one editable raw_inline source object`, () => {
    const { doc, node, pos } = objectIn(item.source, item.format, item.raw);
    assert.equal(serialize(doc.toJSON(), item.format), item.source);
    assert.equal(nodeSpecs.raw_inline.toDOM(node)[2], item.raw, "raw markup is projected as literal text, not interpreted HTML");
    const map = createPositionMap(doc, item.source, item.format);
    const sourceAt = item.source.indexOf(item.raw);
    assert.equal(map.toSource(pos, -1), sourceAt);
    assert.equal(map.toSource(pos + node.nodeSize, 1), sourceAt + item.raw.length);

    const before = EditorState.create({ schema, doc });
    const tr = before.tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: item.edited });
    const changed = planTransaction({ before, after: before.apply(tr), source: item.source, format: item.format,
      map, transactions: [tr] });
    assert.equal(changed.reason, undefined);
    assert.equal(changed.source, item.source.replace(item.raw, item.edited));
    assert.equal(serialize(parse(changed.source, item.format), item.format), changed.source);
  });
}

test("deleting a raw HTML object removes precisely its source spelling", () => {
  const item = cases[0];
  const { doc, node, pos } = objectIn(item.source, item.format, item.raw);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(pos, pos + node.nodeSize);
  const result = planTransaction({ before, after: before.apply(tr), source: item.source, format: item.format,
    map: createPositionMap(doc, item.source, item.format), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, item.source.replace(item.raw, ""));
});

test("malformed raw format suffix stays outside the code object", () => {
  const source = "A `literal`{=r!} token.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const raw = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") raw.push(node.attrs.value); });
  assert.deepEqual(raw, ["`literal`"]);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});

test("other valid Pandoc format identifiers remain literal source objects", () => {
  const source = "A `control`{=openxml} token.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const raw = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") raw.push(node.attrs.value); });
  assert.deepEqual(raw, ["`control`{=openxml}"]);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});
