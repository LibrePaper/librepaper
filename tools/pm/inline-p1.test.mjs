import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, format, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText && node.text === target) found = { node, pos };
  });
  assert.ok(found, `expected editable text ${JSON.stringify(target)}`);
  const changed = new Transform(doc).replaceWith(
    found.pos,
    found.pos + found.node.nodeSize,
    schema.text(replacement, found.node.marks),
  ).doc;
  return { doc, source: serialize(changed.toJSON(), format) };
}

function allNodes(doc, type) {
  const found = [];
  doc.descendants(node => { if (node.type.name === type) found.push(node); });
  return found;
}

test("LaTeX hyperref labels and optional margin notes edit text without rewriting wrappers", () => {
  const hyperref = String.raw`\begin{document}
The details are in \hyperref[sec:methods]{the methods section}.
\end{document}`;
  assert.equal(serialize(parse(hyperref, "latex"), "latex"), hyperref);
  assert.equal(editText(hyperref, "latex", "the methods section", "the procedure section").source,
    hyperref.replace("the methods section", "the procedure section"));

  const margin = String.raw`\begin{document}
The data are from 2019.\marginpar[Left note]{Check the source.}
\end{document}`;
  assert.equal(serialize(parse(margin, "latex"), "latex"), margin);
  assert.equal(editText(margin, "latex", "Check the source.", "Verify the source.").source,
    margin.replace("Check the source.", "Verify the source."));
});

test("Markdown and Quarto autolinks and footnotes keep their native atom boundaries", () => {
  const markdown = "Before <https://example.org> and [^note] after.\n\n[^note]: A separate note.\n";
  for (const format of ["markdown", "quarto"]) {
    const source = markdown;
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const footnote = allNodes(doc, "literal").find(node => node.attrs.raw === "[^note]");
    assert.ok(footnote, `${format}: reference remains one literal atom`);
    assert.equal(footnote.isAtom, true);
    const links = allNodes(doc, "raw_inline");
    assert.deepEqual(links.map(node => node.attrs.value), ["<https://example.org>"]);
    const footnotes = schema.nodeFromJSON(parse("Text^[See [the label](url).] here.", format));
    assert.deepEqual(allNodes(footnotes, "raw_inline").map(node => node.attrs.value), ["^[See [the label](url).]"]);
  }
});

test("Typst link label with bold text and rotate stays one exact object beside editable prose", () => {
  const link = '#link("https://example.org")[*bold* and #rotate(30deg)[turning]]';
  const source = `Before ${link} after.\n\n`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.ok(allNodes(doc, "raw_inline").some(node => node.attrs.value === link), "nested label remains one source object");
  assert.equal(editText(source, "typst", "Before ", "Updated ").source, source.replace("Before", "Updated"));
});

test("Typst link emphasis and rotation retain the exact wrapper on text edits", () => {
  const source = 'Before #link("https://example.org")[*bold* text] and #rotate(15deg)[turning].';
  for (const word of ["bold", "turning"]) {
    assert.equal(editText(source, "typst", word, "new").source, source.replace(word, "new"));
  }
});

test("malformed LaTeX and Typst link syntax round trips without invented link marks", () => {
  const samples = [
    ["latex", String.raw`\begin{document}
Before \hyperref[sec:methods]{unfinished
\end{document}`],
    ["typst", 'Before #link("https://example.org")[unfinished\n\n'],
  ];
  for (const [format, source] of samples) {
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    let links = 0;
    doc.descendants(node => { links += node.marks.filter(mark => mark.type.name === "link").length; });
    assert.equal(links, 0, `${format}: malformed source is not parsed as a link`);
  }
});
