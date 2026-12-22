import assert from "node:assert/strict";
import test from "node:test";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";
import { mathRange } from "../../src/lib/compiler-visual/math.js";
import { linkObjects } from "../../src/lib/compiler-visual/link-objects.js";
import { typstCallAt } from "../../src/lib/compiler-visual/typst-edges.js";

await loadTypstSyntaxForTests();

function project(source) {
  return { main: "main.typ", active: "main.typ", texts: { "main.typ": source } };
}

function rangeFor(source, needle, left = true, right = true) {
  const from = source.indexOf(needle);
  assert.notEqual(from, -1, `missing test fragment: ${needle}`);
  return mathRange({ file: "main.typ", from, to: from + needle.length, left, right }, project(source));
}

test("mathRange returns complete inline and display equations", () => {
  const inline = "Before $x + 1$ after";
  assert.deepEqual(rangeFor(inline, "$x + 1$"), {
    file: "main.typ", from: inline.indexOf("$x"), to: inline.indexOf("$x") + "$x + 1$".length,
  });
  const display = "Before $ x^2 + y^2 $ after";
  assert.deepEqual(rangeFor(display, "$ x^2 + y^2 $"), {
    file: "main.typ", from: display.indexOf("$ x"), to: display.indexOf("$ x") + "$ x^2 + y^2 $".length,
  });
});

test("mathRange rejects partial, malformed, and ambiguous equation gaps", () => {
  assert.equal(rangeFor("$x + 1$", "$x + 1", true, false), null);
  assert.equal(rangeFor("$x + 1", "$x + 1"), null);
  const two = "$x$ + $y$";
  assert.equal(rangeFor(two, two), null);
});

test("Typst syntax ignores hash-like text in strings and comments", () => {
  const source = '#let s = "#call(1)" // #call(2)\n#call(3)';
  assert.equal(typstCallAt(source, source.indexOf("#call(1)")), null);
  assert.equal(typstCallAt(source, source.indexOf("#call(2)")), null);
  assert.equal(typstCallAt(source, source.indexOf("#call(3)"))?.to, source.length);
});

test("Typst syntax ranges use UTF-16 offsets around Unicode", () => {
  const source = '😀 #call("é")';
  const call = typstCallAt(source, source.indexOf("#"));
  assert.ok(call);
  assert.equal(call.from, source.indexOf("#"));
  assert.equal(call.to, source.length);
});

function linkNode(href, text) {
  const textNode = { data: text };
  return {
    namespaceURI: "http://www.w3.org/1999/xhtml",
    getAttribute(name) { return name === "href" ? href : null; },
    querySelectorAll() { return []; },
    textNode,
  };
}

test("linkObjects verifies exact Typst link source and independent body provenance", () => {
  const source = '#link("https://example.test")[Text]';
  const link = linkNode("https://example.test", "Text");
  const doc = { body: { querySelectorAll(selector) { assert.equal(selector, "a[href][data-sourcepos]"); return [link]; } },
    createTreeWalker(node) { assert.equal(node, link); let done = false; return { nextNode() { if (done) return null; done = true; return node.textNode; } }; } };
  const runs = new Map([[link.textNode, [{ editable: true, file: "main.typ", from: source.indexOf("Text"), to: source.indexOf("Text") + 4, start: 0, end: 4 }]]]);
  const found = linkObjects(doc, runs, project(source), () => ({ from: 1, to: source.length }));
  assert.deepEqual(found.get(link), { file: "main.typ", from: 0, to: source.length, raw: source, sourceObject: "typst-link", duplicate: false });
});
