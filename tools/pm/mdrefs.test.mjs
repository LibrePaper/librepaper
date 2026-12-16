import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(doc, needle, replacement) {
  let from;
  doc.descendants((node, position) => {
    if (node.isText && from === undefined) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) from = position + offset;
    }
  });
  assert.notEqual(from, undefined, `text not found: ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, doc.resolve(from + 1).marks()));
  return tr.doc;
}

test("reference links edit visible labels while retaining native keys and definitions", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto"
      ? "---\ntitle: References\n---\n\nRead the [manual][Pandoc Manual] and [guide][guide-ref].\n\n[Pandoc Manual]: <https://pandoc.org/MANUAL.html> \"Pandoc manual\"\n[guide-ref]: https://example.org/guide\n"
      : "Read the [manual][Pandoc Manual] and [guide][guide-ref].\n\n[Pandoc Manual]: <https://pandoc.org/MANUAL.html> \"Pandoc manual\"\n[guide-ref]: https://example.org/guide\n";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const links = [];
    doc.descendants(node => {
      if (node.isText && node.marks.some(mark => mark.type.name === "link")) links.push(node);
    });
    assert.deepEqual(links.map(node => node.text), ["manual", "guide"]);
    assert.equal(links[0].marks.find(mark => mark.type.name === "link").attrs.destination, "https://pandoc.org/MANUAL.html");

    const changed = editText(doc, "manual", "reference");
    const output = serialize(changed.toJSON(), format);
    assert.equal(output, source.replace("[manual][Pandoc Manual]", "[reference][Pandoc Manual]"));
    assert(output.includes("[Pandoc Manual]: <https://pandoc.org/MANUAL.html> \"Pandoc manual\""));
    assert.equal(serialize(schema.nodeFromJSON(parse(output, format)).toJSON(), format), output);
  }
});

test("shortcut and direct links are editable without claiming adjacent, styled, image, or escaped syntax", () => {
  const source = "[manual] [manual][] [manual]{.underline} [direct](https://example.org) ![manual](image.png) \\[escaped][manual]\n\n[manual]: https://pandoc.org/MANUAL.html\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const linked = [];
  doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === "link")) linked.push(node); });
  assert.deepEqual(linked.map(node => node.text), ["manual", "direct"]);
  assert.equal(linked[0].marks.find(mark => mark.type.name === "link").attrs.destination, "https://pandoc.org/MANUAL.html");
  assert.equal(linked[1].marks.find(mark => mark.type.name === "link").attrs.destination, "https://example.org");
  assert.equal(linked.length, 2, "collapsed, attribute, image, and escaped bracket forms remain unlinked");
});

test("footnote references display protected keys and definitions expose editable note prose", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto"
      ? "---\ntitle: Notes\n---\n\nA named note[^note-a] and another[^b2].\n\n[^note-a]: First note.\n\n[^b2]: Second note.\n"
      : "A named note[^note-a] and another[^b2].\n\n[^note-a]: First note.\n\n[^b2]: Second note.\n";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const footnoteLabels = [];
    const paragraphs = [];
    doc.descendants(node => {
      if (node.type.name === "literal" && node.attrs.raw.startsWith("[^")) footnoteLabels.push(node);
      if (node.type.name === "paragraph") paragraphs.push(node);
    });
    assert.deepEqual(footnoteLabels.map(node => node.attrs.value), ["note-a", "b2"]);
    assert.deepEqual(footnoteLabels.map(node => node.attrs.raw), ["[^note-a]", "[^b2]"]);
    assert(paragraphs.some(paragraph => paragraph.textContent === "First note."));
    assert(paragraphs.some(paragraph => paragraph.textContent === "Second note."));

    const nearbyEdit = editText(doc, "named", "cited");
    assert.equal(serialize(nearbyEdit.toJSON(), format), source.replace("named", "cited"));

    const edited = editText(doc, "First note", "Updated note");
    const output = serialize(edited.toJSON(), format);
    assert.equal(output, source.replace("First note", "Updated note"));
    assert(output.includes("[^note-a]: Updated note."));
    assert.equal(serialize(schema.nodeFromJSON(parse(output, format)).toJSON(), format), output);
  }
});
