import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(doc, needle, replacement) {
  let from;
  doc.descendants((node, position) => {
    if (!node.isText || from !== undefined) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) from = position + offset;
  });
  assert.notEqual(from, undefined, `text not found: ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, doc.resolve(from + 1).marks()));
  return tr.doc;
}

test("Markdown and Quarto footnote references are exact inline atoms with editable prose around them", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto"
      ? "---\ntitle: Notes\n---\n\nBefore named[^note-a] and after[^b2].\n\n[^note-a]: First note.\n[^b2]: Second note.\n"
      : "Before named[^note-a] and after[^b2].\n\n[^note-a]: First note.\n[^b2]: Second note.\n";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);

    const references = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "literal" && node.attrs.raw.startsWith("[^")) references.push({ node, pos });
    });
    assert.deepEqual(references.map(({ node }) => [node.attrs.value, node.attrs.raw]), [
      ["note-a", "[^note-a]"],
      ["b2", "[^b2]"],
    ]);
    assert(references.every(({ node }) => node.isAtom && node.isInline));

    const changed = editText(doc, "named", "cited");
    const output = source.replace("named", "cited");
    assert.equal(serialize(changed.toJSON(), format), output);
    assert.equal(serialize(schema.nodeFromJSON(parse(output, format)).toJSON(), format), output);
  }
});

test("footnote-looking link labels and escaped or code text are not mistaken for footnote atoms", () => {
  const source = "A [^linked](https://example.org) link, escaped \\[^escaped], and `[^code]`. A real note[^real].";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const atoms = [];
  const raw = [];
  let links = 0;
  doc.descendants(node => {
    if (node.type.name === "literal" && node.attrs.raw.startsWith("[^")) atoms.push(node.attrs.raw);
    if (node.type.name === "raw_inline") raw.push(node.attrs.value);
    if (node.isText && node.marks.some(mark => mark.type.name === "link")) links++;
  });
  assert.deepEqual(atoms, ["[^real]"]);
  assert.equal(links, 1, "footnote-like link labels remain editable links");
  assert(raw.includes("`[^code]`"));
  assert.equal(serialize(editText(doc, "link,", "reference," ).toJSON(), "markdown"), source.replace("link,", "reference,"));
});
