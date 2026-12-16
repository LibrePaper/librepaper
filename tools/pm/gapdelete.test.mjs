import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const blockTypes = (source, format) => {
  const types = [];
  docFor(source, format).forEach(node => types.push(node.type.name));
  return types;
};
const findTopLevel = (doc, type) => {
  let result = null;
  doc.forEach((node, pos) => { if (!result && node.type.name === type) result = { node, pos }; });
  return result;
};

// Deletes the first top-level object of a type through a real transaction and returns the planned source.
function deleteObject(source, format, type) {
  const before = EditorState.create({ schema, doc: docFor(source, format) });
  const found = findTopLevel(before.doc, type);
  assert.ok(found, `parsed top-level ${type}`);
  const tr = before.tr.delete(found.pos, found.pos + found.node.nodeSize);
  const plan = planTransaction({
    before, after: before.apply(tr), source, format, map: createPositionMap(before.doc, source, format), transactions: [tr],
  });
  assert.ok(plan.changes?.length, `planned ${type} deletion`);
  return plan.source;
}

test("markdown object before a 4-space indented code block keeps the code indentation", () => {
  const source = "Intro text.\n\n$$x + 1$$\n\n    code line\n";
  const planned = deleteObject(source, "markdown", "math_display");
  assert.equal(planned, "Intro text.\n\n    code line\n");
  assert.deepEqual(blockTypes(planned, "markdown"), ["paragraph", "raw_block"]);
});

test("markdown object before a tab-indented code block keeps the tab", () => {
  const source = "Intro text.\n\n$$x + 1$$\n\n\tcode line\n";
  const planned = deleteObject(source, "markdown", "math_display");
  assert.equal(planned, "Intro text.\n\n\tcode line\n");
  assert.deepEqual(blockTypes(planned, "markdown"), ["paragraph", "raw_block"]);
});

test("typst object before an indented list keeps both item indentations as siblings", () => {
  const source = "Intro text.\n\n#set text(size: 11pt)\n\n  - a\n  - b\n";
  const planned = deleteObject(source, "typst", "raw_block");
  assert.equal(planned, "Intro text.\n\n  - a\n  - b\n");
  const reparsed = docFor(planned, "typst");
  assert.deepEqual(blockTypes(planned, "typst"), ["paragraph", "bullet_list"]);
  assert.equal(reparsed.child(1).childCount, 2);
});

test("CRLF markdown object before an indented code block keeps CRLF separators", () => {
  const source = "Intro text.\r\n\r\n$$x + 1$$\r\n\r\n    code line\r\n";
  const planned = deleteObject(source, "markdown", "math_display");
  assert.equal(planned, "Intro text.\r\n\r\n    code line\r\n");
  assert.ok(!/(^|[^\r])\n/.test(planned), "no bare LF");
  assert.deepEqual(blockTypes(planned, "markdown"), ["paragraph", "raw_block"]);
});

test("CRLF typst object before an indented list keeps CRLF separators and both items", () => {
  const source = "Intro text.\r\n\r\n#set text(size: 11pt)\r\n\r\n  - a\r\n  - b\r\n";
  const planned = deleteObject(source, "typst", "raw_block");
  assert.equal(planned, "Intro text.\r\n\r\n  - a\r\n  - b\r\n");
  assert.ok(!/(^|[^\r])\n/.test(planned), "no bare LF");
  assert.deepEqual(blockTypes(planned, "typst"), ["paragraph", "bullet_list"]);
  assert.equal(docFor(planned, "typst").child(1).childCount, 2);
});

test("object first in the document keeps the following block's indentation", () => {
  const source = "$$x + 1$$\n\n    code line\n";
  const planned = deleteObject(source, "markdown", "math_display");
  assert.equal(planned, "    code line\n");
  assert.deepEqual(blockTypes(planned, "markdown"), ["raw_block"]);
});

test("unindented following paragraph and a trailing object keep their previous results", () => {
  const between = "Intro text.\n\n$$x + 1$$\n\nAfter text.\n";
  assert.equal(deleteObject(between, "markdown", "math_display"), "Intro text.\n\nAfter text.\n");
  const last = "Intro text.\n\n$$x + 1$$\n";
  assert.equal(deleteObject(last, "markdown", "math_display"), "Intro text.\n");
});
