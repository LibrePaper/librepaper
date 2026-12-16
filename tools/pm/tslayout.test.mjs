import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const hasBox = node => node.marks.some(mark => mark.type.name === "box");

function findText(doc, predicate) {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.isText && predicate(node)) found = { from: pos, node }; });
  assert.ok(found, "expected a text node");
  return found;
}

// Replace bytes start..end of the matched text node and return the planned source.
function replaceIn(source, predicate, replacement, start = 0, end = null) {
  const doc = docFor(source);
  const range = findText(doc, predicate);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from + start, range.from + (end ?? range.node.text.length));
  const result = planTransaction({
    before, after: before.apply(tr), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [tr],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

const fixture = "Before stays.\n\nInline #box(fill: yellow, inset: 2pt)[highlighted] words.\n\nAfter stays.\n";
const isBoxed = node => hasBox(node) && node.text === "highlighted";

test("typst box fixture round trips, exposes literal prose and edits only its bytes", () => {
  const doc = docFor(fixture);
  assert.equal(serialize(doc.toJSON(), "typst"), fixture);
  doc.descendants(node => { if (node.isText) assert.ok(!node.text.includes("fill")); });
  const boxed = findText(doc, isBoxed);
  assert.equal(boxed.node.marks[0].attrs.args, "fill: yellow, inset: 2pt");
  assert.equal(replaceIn(fixture, node => node.text === "Inline ", "Here", 0, 6), fixture.replace("Inline", "Here"));
  assert.equal(replaceIn(fixture, isBoxed, "marked"), fixture.replace("highlighted", "marked"));
  assert.equal(replaceIn(fixture, node => node.text === " words.", "terms", 1, 6), fixture.replace("words", "terms"));
  assert.equal(replaceIn(fixture, isBoxed, "Z", 0, 1), fixture.replace("[highlighted]", "[Zighlighted]"));
  assert.equal(replaceIn(fixture, isBoxed, "z", 10, 11), fixture.replace("[highlighted]", "[highlightez]"));
});

test("adjacent identical boxes keep separate identities when the second is edited", () => {
  const source = "A #box[a]#box[b] end.\n";
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  assert.equal(replaceIn(source, node => hasBox(node) && node.text === "b", "c"), "A #box[a]#box[c] end.\n");
  assert.equal(replaceIn(source, node => hasBox(node) && node.text === "a", "x"), "A #box[x]#box[b] end.\n");
});

test("the same word inside and outside a box is edited independently", () => {
  const source = "word #box[word] word.\n";
  assert.equal(replaceIn(source, node => node.text === "word ", "term", 0, 4), "term #box[word] word.\n");
  assert.equal(replaceIn(source, node => hasBox(node) && node.text === "word", "term"), "word #box[term] word.\n");
});

test("a box without arguments is editable", () => {
  const source = "Say #box[plain] now.\n";
  const doc = docFor(source);
  assert.equal(findText(doc, hasBox).node.marks[0].attrs.args, "");
  assert.equal(replaceIn(source, hasBox, "other"), "Say #box[other] now.\n");
});

test("arguments with brackets, parentheses or commas in strings do not end the call", () => {
  const source = 'Note #box(stroke: "a]b)c,d", inset: 1pt)[memo] here.\n';
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(findText(doc, hasBox).node.marks[0].attrs.args, 'stroke: "a]b)c,d", inset: 1pt');
  assert.equal(replaceIn(source, hasBox, "notes"), source.replace("[memo]", "[notes]"));
});

test("a standalone literal box line becomes a paragraph with editable prose", () => {
  const source = "#box(fill: yellow)[Note]\n\nNext paragraph.\n";
  const doc = docFor(source);
  assert.equal(doc.child(0).type.name, "paragraph");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(replaceIn(source, hasBox, "Memo"), source.replace("[Note]", "[Memo]"));
});

test("CRLF line endings around a literal box survive an edit", () => {
  const source = "Inline #box(fill: yellow, inset: 2pt)[highlighted] words.\r\n\r\nAfter.\r\n";
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  assert.equal(replaceIn(source, isBoxed, "marked"), source.replace("highlighted", "marked"));
});

test("boxes with math, references, emphasis, nested calls, images or line breaks stay protected", () => {
  const protectedForms = [
    "Math #box[$x$] here.\n",
    "See #box[@smith] here.\n",
    "Emph #box[*bold*] here.\n",
    "Call #box[#text(fill: red)[x]] here.\n",
    '#box(image("a.png"))\n',
    "#box[\n  two lines\n]\n",
  ];
  for (const source of protectedForms) {
    const doc = docFor(source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
    doc.descendants(node => {
      if (node.isText) {
        assert.ok(!hasBox(node), source);
        assert.ok(!node.text.includes("#box"), source);
      }
    });
  }
});
