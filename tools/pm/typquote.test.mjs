import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const roundTrip = (doc, source) => assert.equal(serialize(doc.toJSON(), "typst"), source);
const quotes = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "container" && node.attrs.environment === "quote") found.push(pos); });
  return found;
};
const locateAfter = (doc, needle, minPos) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText || pos < minPos) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};
const editWord = (source, doc, needle, minPos, replacement) => {
  const range = locateAfter(doc, needle, minPos);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, range.from, range.to);
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  }).source;
};

test("Typst block quote fixture is a quote container with exact body edits", () => {
  const source = "Before stays.\n\n#quote(block: true)[\n  You cannot pass. The dark fire will not avail you.\n]\n\nAfter stays.\n";
  const doc = docFor(source);
  roundTrip(doc, source);
  assert.equal(quotes(doc).length, 1);
  const pos = quotes(doc)[0];
  doc.nodeAt(pos).descendants(node => {
    if (node.isText) assert.ok(!node.text.includes("#quote(") && !node.text.includes("]"));
  });
  const result = editWord(source, doc, "cannot", pos, "may not");
  assert.equal(result, source.replace("cannot", "may not"));
});

test("Typst block quote without blank lines keeps neighbouring prose separate", () => {
  const source = "Prose before.\n#quote(block: true)[\n  Quoted line.\n]\nProse after.";
  const doc = docFor(source);
  roundTrip(doc, source);
  assert.equal(quotes(doc).length, 1);
  const pos = quotes(doc)[0];
  assert.equal(doc.nodeAt(pos).childCount, 1);
  assert.equal(editWord(source, doc, "Quoted", pos, "Cited"), source.replace("Quoted", "Cited"));
});

test("Typst block quote with two body paragraphs and repeated words", () => {
  const source = "The fire starts.\n\n#quote(block: true)[\n  The fire burns.\n\n  The fire spreads.\n]\n\nThe fire ends.";
  const doc = docFor(source);
  roundTrip(doc, source);
  const pos = quotes(doc)[0];
  assert.equal(doc.nodeAt(pos).childCount, 2);
  const result = editWord(source, doc, "fire", pos, "flame");
  assert.equal(result, source.replace("The fire burns.", "The flame burns."));
});

test("Typst block quote keeps emphasis and nested brackets in the body", () => {
  const source = "#quote(block: true)[\n  A *bold* claim with [bracket] inside.\n]";
  const doc = docFor(source);
  roundTrip(doc, source);
  assert.equal(quotes(doc).length, 1);
  assert.equal(editWord(source, doc, "claim", quotes(doc)[0], "statement"), source.replace("claim", "statement"));
});

test("Typst block quote accepts quotes argument and single-line bodies", () => {
  const plain = "#quote(block: true, quotes: false)[\n  Plain text.\n]";
  const doc = docFor(plain);
  roundTrip(doc, plain);
  assert.equal(doc.nodeAt(quotes(doc)[0]).attrs.args, "block: true, quotes: false");
  const single = "#quote(block: true)[Text.]";
  const oneLine = docFor(single);
  roundTrip(oneLine, single);
  assert.equal(quotes(oneLine).length, 1);
});

test("Typst block quote CRLF source round trips and edits in place", () => {
  const source = "Before.\r\n\r\n#quote(block: true)[\r\n  Windowed text.\r\n]\r\n\r\nAfter.\r\n";
  const doc = docFor(source);
  roundTrip(doc, source);
  assert.equal(editWord(source, doc, "Windowed", quotes(doc)[0], "Edited"), source.replace("Windowed", "Edited"));
});

test("Typst block quote declines stay native source and expose no quote container", () => {
  const declined = [
    "#quote(block: true, attribution: [Author])[\n  Words.\n]",
    "#quote(block: false)[\n  Inline words.\n]",
    "#quote[\n  Plain.\n]",
    "#quote(block: true)[\n  Unclosed words.\n",
  ];
  for (const source of declined) {
    const doc = docFor(source);
    roundTrip(doc, source);
    assert.deepEqual(quotes(doc), [], source);
  }
});
