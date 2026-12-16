import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function findText(doc, value) {
  let found;
  doc.descendants(node => {
    if (node.isText && node.text === value) found = node;
  });
  return found;
}

function updateLabel(format, source, oldLabel, newLabel) {
  const doc = schema.nodeFromJSON(parse(source, format));
  const original = findText(doc, oldLabel);
  assert(original, `expected editable text ${oldLabel}`);
  assert(original.marks.some(mark => mark.type.name === "link"), "visible label carries a link mark");
  assert.equal(serialize(doc.toJSON(), format), source);
  const replacement = schema.text(newLabel, original.marks);
  let position;
  doc.descendants((node, pos) => { if (node === original) position = pos; });
  const edited = new Transform(doc).replaceWith(position, position + original.nodeSize, replacement).doc;
  return serialize(edited.toJSON(), format);
}

test("editable link labels preserve Markdown destinations and titles", () => {
  for (const [source, label, replacement] of [
    ['Before [project page](https://example.org/path_(part) "Docs") after.\n\n', "project page", "updated page"],
    ["See [the site](../guide.md 'Guide title') now.\n\n", "the site", "the handbook"],
  ]) {
    assert.equal(updateLabel("markdown", source, label, replacement), source.replace(label, replacement));
    assert.equal(updateLabel("quarto", source, label, replacement), source.replace(label, replacement));
  }
});

test("editable LaTeX and Typst link labels keep their original targets", () => {
  const latex = String.raw`\begin{document}
Before \href {https://example.org?a=1&b=2} {project page} after.
\end{document}`;
  assert.equal(updateLabel("latex", latex, "project page", "updated page"), latex.replace("project page", "updated page"));

  const typst = 'Before #link("https://typst.app/docs")[documentation] after.\n\n';
  assert.equal(updateLabel("typst", typst, "documentation", "the docs"), typst.replace("documentation", "the docs"));
});

test("complex styled link labels remain opaque while adjacent prose stays editable", () => {
  const source = "Before [**bold** and *italic* text](https://example.org) after.\n\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert(doc.firstChild.content.content.some(node => node.type.name === "raw_inline" && node.attrs.value.startsWith("[**bold**")));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});
