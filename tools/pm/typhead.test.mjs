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
  let headingPosition = null;
  doc.descendants((node, pos) => { if (headingPosition == null && node.type.name === "heading") headingPosition = pos; });
  assert.notEqual(headingPosition, null);
  const heading = doc.nodeAt(headingPosition);
  const transaction = state.tr.setNodeMarkup(headingPosition, undefined, { ...heading.attrs, level });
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

test("Typst heading depth calls are editable headings and preserve depth when re-leveled", () => {
  const section = "#heading(depth: 1)[Section]";
  const subsection = "#heading(depth: 2)[Subsection]";
  assert.equal(docFor(section).firstChild.type.name, "heading");
  assert.equal(docFor(section).firstChild.attrs.level, 1);
  assert.equal(docFor(subsection).firstChild.type.name, "heading");
  assert.equal(docFor(subsection).firstChild.attrs.level, 2);
  assert.equal(roundTrip(section), section);
  assert.equal(roundTrip(subsection), subsection);
  assert.equal(editTitle(subsection, "Subsection", "Methods"), "#heading(depth: 2)[Methods]");
  assert.equal(setLevel(subsection, 3), "#heading(depth: 3)[Subsection]");
});

test("Typst heading depth remains editable after a heading offset setting", () => {
  const source = "#set heading(offset: 1)\n#heading(depth: 2)[Section]\n";
  const doc = docFor(source);
  const headings = doc.content.content.filter(node => node.type.name === "heading");
  assert.equal(headings.length, 1);
  assert.equal(headings[0].attrs.level, 3);
  assert.equal(roundTrip(source), source);
  assert.equal(setLevel(source, 2), "#set heading(offset: 1)\n#heading(depth: 1)[Section]\n");
  assert.equal(setLevel(source, 3), source);
});

test("heading offsets apply to marker and depth headings but not explicit level", () => {
  const source = "#set heading(offset: 1)\n= Marker\n#heading(depth: 2)[Relative]\n#heading(level: 2)[Absolute]\n";
  const doc = docFor(source);
  assert.deepEqual(doc.content.content.filter(node => node.type.name === "heading").map(node => node.attrs.level), [2, 3, 2]);
  const relativeDoc = docFor(source);
  let position = null;
  relativeDoc.descendants((node, pos) => { if (position == null && node.type.name === "heading" && node.textContent === "Relative") position = pos; });
  const state = EditorState.create({ schema, doc: relativeDoc });
  const heading = relativeDoc.nodeAt(position);
  const transaction = state.tr.setNodeMarkup(position, undefined, { ...heading.attrs, level: 4 });
  const result = planTransaction({ before: state, after: state.apply(transaction), source, format: "typst", map: createPositionMap(relativeDoc, source, "typst"), transactions: [transaction] });
  assert.equal(result.source, source.replace("depth: 2", "depth: 3"));

  let absolutePosition = null;
  doc.descendants((node, pos) => { if (absolutePosition == null && node.type.name === "heading" && node.textContent === "Absolute") absolutePosition = pos; });
  const absoluteState = EditorState.create({ schema, doc });
  const absolute = doc.nodeAt(absolutePosition);
  const absoluteTransaction = absoluteState.tr.setNodeMarkup(absolutePosition, undefined, { ...absolute.attrs, level: 3 });
  const absoluteResult = planTransaction({ before: absoluteState, after: absoluteState.apply(absoluteTransaction), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [absoluteTransaction] });
  assert.equal(absoluteResult.source, source.replace("level: 2", "level: 3"));
});

test("heading offset settings in the body affect only following headings", () => {
  const source = "= Before\n#set heading(offset: 1)\n= After\n";
  const doc = docFor(source);
  assert.deepEqual(doc.content.content.filter(node => node.type.name === "heading").map(node => node.attrs.level), [1, 2]);
  assert.equal(roundTrip(source), source);
});

test("title edits preserve deep heading markers and depth arguments with offsets", () => {
  const source = "#set heading(offset: 1)\n======= Deep marker\n#heading(depth: 6)[Deep call]\n";
  const doc = docFor(source);
  assert.deepEqual(doc.content.content.filter(node => node.type.name === "heading").map(node => node.attrs.level), [8, 7]);
  assert.equal(editTitle(source, "Deep marker", "Changed"), source.replace("Deep marker", "Changed"));
  assert.equal(editTitle(source, "Deep call", "Changed"), source.replace("Deep call", "Changed"));
});

test("heading offsets inside raw code do not affect following headings", () => {
  const source = "```typ\n#set heading(offset: 5)\n```\n= Section\n";
  const doc = docFor(source);
  const heading = doc.content.content.find(node => node.type.name === "heading");
  assert.equal(heading.attrs.level, 1);
  assert.equal(roundTrip(source), source);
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
    "#heading(2, numbering: none)[Ack]\n",
    "#heading(depth: 2, level: 1)[Ack]\n",
    "#heading(depth: 7)[Ack]\n",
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
