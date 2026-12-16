import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const roundTrip = source => serialize(docFor(source).toJSON(), "typst");
const headingTitles = doc => doc.content.content.filter(node => node.type.name === "heading").map(node => node.textContent);

function locateText(doc, needle, last = false) {
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text.indexOf(needle); at >= 0; at = node.text.indexOf(needle, at + 1)) {
      found.push({ from: pos + at, to: pos + at + needle.length });
    }
  });
  assert.ok(found.length, `missing text: ${needle}`);
  return last ? found.at(-1) : found[0];
}

// Replaces one title occurrence through a real transaction and returns the planned source.
function editTitle(source, needle, replacement, last = false) {
  const doc = docFor(source);
  const range = locateText(doc, needle, last);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, range.from, range.to);
  const map = createPositionMap(doc, source, "typst");
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst", map, transactions: [transaction],
  }).source;
}

// Changes a heading's level attribute through a real transaction.
function setLevel(source, level) {
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.setNodeMarkup(0, undefined, { ...doc.firstChild.attrs, level });
  const map = createPositionMap(doc, source, "typst");
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst", map, transactions: [transaction],
  }).source;
}

test("Typst unnumbered heading call is an editable heading with exact bytes", () => {
  const source = "#set heading(numbering: \"1.\")\n\nBefore stays.\n\n= Numbered section\n#heading(numbering: none)[Acknowledgments]\n= Another numbered section\n\nAfter stays.\n";
  const doc = docFor(source);
  assert.deepEqual(headingTitles(doc), ["Numbered section", "Acknowledgments", "Another numbered section"]);
  assert.equal(roundTrip(source), source);
  assert.equal(editTitle(source, "Acknowledgments", "Thanks"), source.replace("Acknowledgments", "Thanks"));
});

test("Typst heading call keeps a label after the bracket", () => {
  const source = "#heading(numbering: none)[Acknowledgments] <ack>\n\nText.\n";
  const doc = docFor(source);
  assert.equal(doc.firstChild.type.name, "heading");
  assert.equal(doc.firstChild.attrs.label, "<ack>");
  assert.equal(roundTrip(source), source);
  assert.equal(editTitle(source, "Acknowledgments", "Thanks"), source.replace("Acknowledgments", "Thanks"));
});

test("Typst heading call reads and changes an existing level argument", () => {
  const source = "#heading(level: 2, numbering: none)[Methods]";
  assert.equal(docFor(source).firstChild.attrs.level, 2);
  assert.equal(roundTrip(source), source);
  assert.equal(setLevel(source, 3), "#heading(level: 3, numbering: none)[Methods]");
});

test("Typst heading call inserts a level when none exists", () => {
  assert.equal(setLevel("#heading(numbering: none)[Methods]", 2), "#heading(level: 2, numbering: none)[Methods]");
  assert.equal(setLevel("#heading[Methods]", 2), "#heading(level: 2)[Methods]");
  assert.equal(setLevel("#heading()[Methods]", 2), "#heading(level: 2)[Methods]");
});

test("Typst heading call keeps bold markup and nested brackets in the title", () => {
  const source = "#heading(numbering: none)[*Bold* and [nested] text]\n";
  assert.equal(docFor(source).firstChild.type.name, "heading");
  assert.equal(roundTrip(source), source);
  assert.equal(editTitle(source, "Bold", "Bolder"), "#heading(numbering: none)[*Bolder* and [nested] text]\n");
});

test("Typst heading call without arguments round trips and edits", () => {
  const source = "#heading[Methods]\n";
  assert.equal(docFor(source).firstChild.type.name, "heading");
  assert.equal(roundTrip(source), source);
  assert.equal(editTitle(source, "Methods", "Results"), "#heading[Results]\n");
});

test("Typing a closing bracket in a heading call title escapes it", () => {
  const source = "#heading(numbering: none)[Ack]\n";
  const result = editTitle(source, "Ack", "Ack]");
  assert.equal(result, "#heading(numbering: none)[Ack\\]]\n");
  assert.equal(docFor(result).firstChild.type.name, "heading");
});

test("Typst heading call level changes keep bold, nested brackets and inline calls", () => {
  const bold = "#heading(numbering: none)[*Bold* and [nested] text]";
  assert.equal(setLevel(bold, 2), "#heading(level: 2, numbering: none)[*Bold* and [nested] text]");
  const inline = "#heading(numbering: none)[Fill #text(fill: red)[x] here]";
  assert.equal(setLevel(inline, 2), "#heading(level: 2, numbering: none)[Fill #text(fill: red)[x] here]");
  assert.equal(roundTrip(inline), inline);
});

test("Typst heading call handles CRLF line endings", () => {
  const source = "= Intro\r\n#heading(numbering: none)[Ack]\r\n= Next\r\n";
  assert.deepEqual(headingTitles(docFor(source)), ["Intro", "Ack", "Next"]);
  assert.equal(roundTrip(source), source);
  assert.equal(editTitle(source, "Ack", "Thanks"), source.replace("Ack", "Thanks"));
});

test("Only the second of two identical heading call titles changes", () => {
  const source = "#heading(numbering: none)[Notes]\n\n#heading(numbering: none)[Notes]\n";
  const result = editTitle(source, "Notes", "Appendix", true);
  const at = source.lastIndexOf("Notes");
  assert.equal(result, source.slice(0, at) + "Appendix" + source.slice(at + "Notes".length));
});

test("Unsupported heading call forms stay raw blocks and round trip", () => {
  const forms = [
    "#heading(depth: 2)[Ack]\n",
    "#heading(2, numbering: none)[Ack]\n",
    "#heading(\n  numbering: none\n)[Ack]\n",
  ];
  for (const source of forms) {
    const doc = docFor(source);
    assert.equal(doc.firstChild.type.name, "raw_block", source);
    assert.equal(roundTrip(source), source, source);
  }
});

test("A heading call followed by prose leaves adjacent text editable", () => {
  const source = "#heading(numbering: none)[Ack] trailing prose\n";
  const paragraph = docFor(source).firstChild;
  assert.equal(paragraph.firstChild.type.name, "raw_inline");
  assert.equal(paragraph.lastChild.text, " trailing prose");
  assert.equal(roundTrip(source), source);
});
