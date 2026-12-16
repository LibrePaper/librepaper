import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixtureSource = id => fixtures.find(item => item.id === id).source;
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "latex"));
const blocks = doc => doc.content.content;
const containers = (doc, environment) => blocks(doc).filter(node => node.type.name === "container" && node.attrs.environment === environment);
const rawBlocks = doc => blocks(doc).filter(node => node.type.name === "raw_block").map(node => node.attrs.value);
const locateNode = (doc, type, predicate) => {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.type.name === type && predicate(node)) found = { node, pos }; });
  assert.ok(found, `missing ${type}`);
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
// Apply one edit to the parsed document and return the planned native source.
const planEdit = (doc, source, edit) => {
  const state = EditorState.create({ schema, doc });
  const transaction = edit(state.tr);
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  }).source;
};

test("Declared-environment and drawn-figure fixtures round trip unchanged", () => {
  for (const id of ["latex.macro.newenvironment", "latex.macro.renewcommand"]) {
    const source = fixtureSource(id);
    assert.equal(serialize(docFor(source).toJSON(), "latex"), source, id);
  }
  const figure = containers(docFor(fixtureSource("latex.macro.renewcommand")), "figure")[0];
  assert.ok(figure);
  assert.equal(figure.childCount, 2);
  assert.deepEqual([0, 1].map(index => figure.child(index).type.name), ["paragraph", "paragraph"]);
});

test("A newenvironment definition is one raw block and its uses become a container", () => {
  const source = fixtureSource("latex.macro.newenvironment");
  const doc = docFor(source);
  const definition = fixtures.find(item => item.id === "latex.macro.newenvironment").example.split("\n\n")[0];
  // Trailing blank lines can join the raw chunk, so compare the trimmed value.
  assert.deepEqual(rawBlocks(doc).filter(value => value.includes("\\newenvironment")).map(value => value.trim()), [definition]);
  assert.equal(containers(doc, "keyfinding").length, 1);
});

test("Typing in a declared environment and in a drawn figure caption splices the source", () => {
  const source = fixtureSource("latex.macro.newenvironment");
  const doc = docFor(source);
  const effect = locateText(doc, "effect");
  assert.equal(planEdit(doc, source, tr => tr.insertText("impact", effect.from, effect.to)), source.replace("effect", "impact"));

  const drawn = fixtureSource("latex.macro.renewcommand");
  const drawnDoc = docFor(drawn);
  const sketch = locateText(drawnDoc, "Sketch");
  assert.equal(planEdit(drawnDoc, drawn, tr => tr.insertText("Schematic", sketch.from, sketch.to)), drawn.replace("Sketch", "Schematic"));
});

test("Removing the inline rule from a drawn figure reparses to the same two-paragraph container", () => {
  const source = fixtureSource("latex.macro.renewcommand");
  const doc = docFor(source);
  const rule = locateNode(doc, "raw_inline", node => node.attrs.value === "\\rule{3cm}{1cm}");
  const planned = planEdit(doc, source, tr => tr.delete(rule.pos, rule.pos + rule.node.nodeSize));
  const expected = source.replace("\\rule{3cm}{1cm}", "");
  assert.equal(planned, expected);
  const [figure] = containers(docFor(expected), "figure");
  assert.equal(figure.childCount, 2);
  assert.equal(figure.child(0).childCount, 0);
  assert.equal(figure.child(1).type.name, "paragraph");
});

test("A declaration in the preamble makes its environment a container", () => {
  const source = "\\documentclass{article}\n\\newenvironment{note}{\\par\\smallskip\\textbf{Note.}}{\\par}\n\\begin{document}\n\nBefore stays.\n\n\\begin{note}\nThe body is prose.\n\\end{note}\n\n\\end{document}\n";
  const doc = docFor(source);
  assert.equal(containers(doc, "note").length, 1);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("Undeclared environments keep their uses as raw blocks", () => {
  const cases = [
    ["argbox", "\\newenvironment{argbox}[1]{\\par\\textbf{Box.}}{\\par}"],
    ["grid", "\\newenvironment{grid}{\\begin{tabular}{l}}{\\end{tabular}}"],
    ["hidden", "% \\newenvironment{hidden}{\\par}{\\par}"],
  ];
  for (const [name, definition] of cases) {
    const source = `\\documentclass{article}\n${definition}\n\\begin{document}\n\n\\begin{${name}}\nText here.\n\\end{${name}}\n\n\\end{document}\n`;
    const doc = docFor(source);
    assert.equal(containers(doc, name).length, 0, name);
    assert.ok(rawBlocks(doc).some(value => value.startsWith(`\\begin{${name}}`)), name);
    assert.equal(serialize(doc.toJSON(), "latex"), source, name);
  }
});

test("A zero-argument xparse prose wrapper declares an editable environment", () => {
  const source = "\\documentclass{article}\n\\NewDocumentEnvironment{abstractnote}{}{\\par\\textbf{Note.}}{\\par}\n\\begin{document}\n\n\\begin{abstractnote}\nEditable body.\n\\end{abstractnote}\n\n\\end{document}\n";
  const doc = docFor(source);
  assert.equal(containers(doc, "abstractnote").length, 1);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("Argumentful and unsafe xparse environment declarations remain opaque", () => {
  for (const [name, signature, ending] of [["argnote", "m", "\\par"], ["unsafe", "", "\\label{bad}"]]) {
    const source = `\\documentclass{article}\n\\NewDocumentEnvironment{${name}}{${signature}}{\\par\\textbf{Note.}}{${ending}}\n\\begin{document}\n\n\\begin{${name}}\nBody.\n\\end{${name}}\n\n\\end{document}\n`;
    const doc = docFor(source);
    assert.equal(containers(doc, name).length, 0, name);
    assert.equal(serialize(doc.toJSON(), "latex"), source, name);
  }
});

test("An explicit zero argument newenvironment declaration is prose-safe", () => {
  const source = "\\documentclass{article}\n\\newenvironment{plainzero}[0]{\\par}{\\par}\n\\begin{document}\n\n\\begin{plainzero}\nBody.\n\\end{plainzero}\n\n\\end{document}\n";
  const doc = docFor(source);
  assert.equal(containers(doc, "plainzero").length, 1);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("An untitled environment whose body starts with [1] stays a raw block", () => {
  const source = "\\documentclass{article}\n\\newenvironment{plain}{\\par}{\\par}\n\\begin{document}\n\n\\begin{plain}\n[1] Results follow.\n\\end{plain}\n\n\\end{document}\n";
  const doc = docFor(source);
  assert.equal(containers(doc, "plain").length, 0);
  assert.ok(rawBlocks(doc).some(value => value.startsWith("\\begin{plain}")));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("A figure with includegraphics stays a figure node and a caption label keeps the drawn container", () => {
  const figure = locateNode(docFor(fixtureSource("latex.figure.float-basic")), "figure", () => true);
  assert.equal(figure.node.type.name, "figure");
  const source = "\\documentclass{article}\n\\begin{document}\n\nBefore stays.\n\n\\begin{figure}[h]\n  \\centering\n  \\rule{3cm}{1cm}\n  \\caption{Sketch of the sampling frame.}\\label{fig:sketch}\n\\end{figure}\n\n\\end{document}\n";
  const doc = docFor(source);
  const [drawn] = containers(doc, "figure");
  assert.equal(drawn.childCount, 2);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});
