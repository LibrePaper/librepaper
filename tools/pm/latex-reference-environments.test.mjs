import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(doc, needle, replacement) {
  let from, marks = [];
  doc.descendants((node, pos) => {
    if (from == null && node.isText) {
      const at = node.text.indexOf(needle);
      if (at >= 0) { from = pos + at; marks = node.marks; }
    }
  });
  assert.ok(Number.isInteger(from), `missing editable prose ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, marks));
  return tr.doc;
}

test("appendices environment exposes section headings and body prose", () => {
  const source = String.raw`\begin{appendices}
\section{Robustness checks}
Results hold with alternative rainfall measures.
\end{appendices}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.childCount, 1);
  const appendix = doc.firstChild;
  assert.equal(appendix.type.name, "container");
  assert.equal(appendix.attrs.environment, "appendices");
  assert.deepEqual(Array.from({ length: appendix.childCount }, (_, index) => appendix.child(index).type.name), ["heading", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(serialize(edit(doc, "Robustness checks", "Sensitivity checks").toJSON(), "latex"),
    source.replace("Robustness checks", "Sensitivity checks"));
  assert.equal(serialize(edit(doc, "alternative rainfall", "other rainfall").toJSON(), "latex"),
    source.replace("alternative rainfall", "other rainfall"));
});

test("refsection keeps citations editable and bibliography command intact", () => {
  const source = String.raw`\begin{refsection}
Rainfall matters \parencite{smith2020}.
\printbibliography
\end{refsection}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const citations = [], raw = [], prose = [];
  doc.descendants(node => {
    if (node.type.name === "citation") citations.push(node);
    if (node.type.name === "raw_inline") raw.push(node.attrs.value);
    if (node.isText) prose.push(node.text);
  });
  assert.equal(doc.firstChild.attrs.environment, "refsection");
  assert.equal(citations.length, 1);
  assert.equal(citations[0].attrs.value, "smith2020");
  assert.ok(raw.includes(String.raw`\printbibliography`));
  assert.ok(prose.includes("Rainfall matters "));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(serialize(edit(doc, "Rainfall matters", "Rainfall helps").toJSON(), "latex"),
    source.replace("Rainfall matters", "Rainfall helps"));
});

test("printbibliography options stay with the command and escaped spellings stay literal", () => {
  const source = String.raw`Before \printbibliography[heading={none}] and \\printbibliography.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, [String.raw`\printbibliography[heading={none}]`]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const standalone = String.raw`\printbibliography[heading={none}]`;
  const object = schema.nodeFromJSON(parse(standalone, "latex"));
  assert.equal(object.firstChild.type.name, "raw_block");
  assert.equal(object.firstChild.attrs.value, standalone);
  assert.equal(serialize(object.toJSON(), "latex"), standalone);
});
