import assert from "node:assert/strict";
import test from "node:test";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { encode, formatFor } from "../../src/lib/compiler-visual/encode.js";
import { formatPlan, headingEnvelope } from "../../src/lib/compiler-visual/format.js";
import { taskProjection, taskEdit } from "../../src/lib/compiler-visual/tasks.js";
import { structure } from "../../src/lib/compiler-visual/structure.js";
import { paragraphAfter } from "../../src/lib/compiler-visual/paragraph.js";
import { mathRange } from "../../src/lib/compiler-visual/math.js";
import { orgLinkRange, orgSourceBlock } from "../../src/lib/compiler-visual/org-objects.js";

await loadOrgSyntaxForTests();
const file = "draft.org";
const project = source => ({ main: file, texts: { [file]: source } });

test("Org compiler typing preserves native delimiters and table cells", () => {
  assert.equal(formatFor(project(""), file), "org");
  const insert = (source, at, text) => encode(project(source), file, at, at, text);
  assert.equal(insert("Heading", 0, "* "), null);
  assert.equal(insert("before *bold*", 9, "g"), "g");
  assert.equal(insert("~code~", 2, "~"), null);
  assert.equal(insert("=code=", 2, "x"), "x");
  assert.equal(insert("| cell | other |\n", 3, "é"), "é");
  assert.equal(insert("| cell | other |\n", 3, "|"), null);
});

test("Org toolbar uses native syntax for new and existing blocks and selected prose", () => {
  assert.equal(headingEnvelope("org", "", 0, "A", 2).insert, "** A");
  const range = { anchor: 0, head: 4 };
  const selection = { from: 1, to: 5, $from: { sameParent: () => true, doc: { textBetween: () => "Body" } } };
  for (const [name, expected] of Object.entries({ h2: "** Body", bullet: "- Body", bold: "*Body*", italic: "/Body/" }))
    assert.equal(formatPlan("Body", "org", range, selection, name)?.source, expected);
});

test("Org Enter and Backspace use native item and paragraph ownership", () => {
  const edit = (source, at, op) => structure(project(source), file, at, op)?.source;
  assert.equal(edit("LeftRight", 4, "split"), "Left\n\nRight");
  assert.equal(edit("Left\n\nRight", 6, "join"), "LeftRight");
  assert.equal(edit("- LeftRight\n", 6, "split"), "- Left\n- Right\n");
  assert.equal(edit("- Left\n", 2, "join"), "Left\n");
  const after = paragraphAfter(project("* Title\r\nBody"), file, 7);
  assert.equal(after.at, 7);
  assert.equal(after.insert, "\r\n\r\n\r\n");
});

test("The Org link pencil and label refer to the link containing the verified run", () => {
  const source = "[[https://a.org][word]] [[https://b.org][word]]";
  const from = source.lastIndexOf("word"), to = from + 4;
  const node = {}, queue = [node];
  const link = { ownerDocument: { createTreeWalker: () => ({ nextNode: () => queue.shift() }) } };
  const runs = new Map([[node, [{ file, from, to, editable: true }]]]);
  const range = orgLinkRange(link, source, file, runs);
  assert.equal(source.slice(range.from, range.to), "[[https://b.org][word]]");
  assert.equal(encode(project(source), file, from, to, "label"), "label");
  assert.equal(encode(project(source), file, from, to, "]]"), null);
});

test("Only an isolated Org equation or source block is a pencil target", () => {
  const gap = { file, from: 1, to: 6, left: true, right: true };
  assert.deepEqual(mathRange(gap, project("A $x$ B")), { file, from: 2, to: 5 });
  assert.equal(mathRange({ ...gap, to: 10 }, project("A $x$ $x$ B")), null);
  const source = "A\n\n#+begin_src r\nx < 2\n#+end_src\n\nB";
  const a = { length: 1 }, b = { length: 1 };
  const runs = new Map([[a, [{ editable: true, file, to: 1, end: 1 }]],
    [b, [{ editable: true, file, from: source.length - 1, start: 0 }]]]);
  const block = { previousElementSibling: { matches: () => true, lastChild: a },
    nextElementSibling: { matches: () => true, firstChild: b }, textContent: "x < 2\n" };
  assert.deepEqual(orgSourceBlock(block, file, source, runs), { from: 3, to: source.length - 3 });
  assert.equal(orgSourceBlock({ ...block, textContent: "x < 3" }, file, source, runs), null);
});


test("Org checkbox edits keep the native partial state and capital X", () => {
  const source = "- [-] *Read*\n";
  const text = { nodeType: 3, data: "Read" };
  const checkbox = { nodeType: 1, checked: false, matches: () => true, closest: () => item, children: [] };
  const item = { nodeType: 1, matches: () => false, children: [checkbox], childNodes: [checkbox, text] };
  const runs = new Map([[text, [{ file, editable: true, from: source.indexOf("Read") }]]]);
  const { state, target } = taskProjection(project(source), runs).describe(item);
  assert.equal(state, "doing");
  assert.deepEqual(taskEdit(source, target), { from: 3, to: 4, expected: "-", insert: "X" });
});
