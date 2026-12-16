import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const navySource = fixtures.find(item => item.id === "typst.graphics.color-named").source;
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const rectNodes = doc => {
  const found = [];
  doc.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "rect") found.push(node); });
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
const typeAt = (doc, source, from, to, text) => {
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(text, from, to);
  const map = createPositionMap(doc, source, "typst");
  return planTransaction({ before: state, after: state.apply(transaction), source, format: "typst", map, transactions: [transaction] });
};

test("literal Typst rect exposes its prose and keeps every native option", () => {
  const doc = docFor(navySource);
  const [rect] = rectNodes(doc);
  assert.ok(rect);
  assert.equal(rect.attrs.args, "fill: navy, stroke: 1pt + black");
  assert.equal(rect.textContent, "Navy box");
  assert.equal(serialize(doc.toJSON(), "typst"), navySource);
});

test("editing the navy box splices only the typed characters", () => {
  const doc = docFor(navySource);
  const box = locateText(doc, "box");
  const over = typeAt(doc, navySource, box.from, box.to, "crate");
  assert.equal(over.source, navySource.replace("Navy box]]", "Navy crate]]"));

  const end = locateText(doc, "Navy box");
  const appended = typeAt(doc, navySource, end.to, end.to, "!");
  assert.equal(appended.source, navySource.replace("Navy box]]", "Navy box!]]"));
});

test("a typed closing bracket is escaped and cannot close the body", () => {
  const doc = docFor(navySource);
  const end = locateText(doc, "Navy box");
  const result = typeAt(doc, navySource, end.to, end.to, "]");
  assert.equal(result.source, navySource.replace("Navy box]]", "Navy box\\]]]"));
});

test("CRLF documents round trip the literal rect", () => {
  const source = navySource.replace(/\n/g, "\r\n");
  const doc = docFor(source);
  assert.equal(rectNodes(doc)[0]?.attrs.args, "fill: navy, stroke: 1pt + black");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("a plain bracketed rect is a container with its prose", () => {
  const source = "Before stays.\n\n#rect[Plain]\n\nAfter stays.\n";
  const doc = docFor(source);
  const [rect] = rectNodes(doc);
  assert.ok(rect);
  assert.equal(rect.attrs.args, "");
  assert.equal(rect.textContent, "Plain");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("a literal rect on a line next to prose stays its own block", () => {
  const source = "Intro line.\n#rect(fill: navy)[Navy box]\nOutro line.\n";
  const doc = docFor(source);
  assert.equal(rectNodes(doc).length, 1);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("rects that are not literal containers stay as they are today", () => {
  const cases = [
    "Before.\n\n#rect(width: 3cm)\n\nAfter.\n",
    "See #rect(fill: navy)[Navy box] here.\n",
    "Before.\n\n#rect(fill: theme)[Navy box]\n\nAfter.\n",
    "Before.\n\n#rect(fill: navy)[Navy #box[x]]\n\nAfter.\n",
    "Before.\n\n#rect(fill: navy)[Navy box] <tag>\n\nAfter.\n",
  ];
  for (const source of cases) {
    const doc = docFor(source);
    assert.equal(rectNodes(doc).length, 0, source);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  }
});
