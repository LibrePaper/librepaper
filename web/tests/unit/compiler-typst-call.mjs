import assert from "node:assert/strict";
import test from "node:test";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";
import { typstCallRange, typstCallTargets, typstEdges } from "../../src/lib/compiler-visual/typst-edges.js";

await loadTypstSyntaxForTests();

test("Typst overlay owns the markup hash for an exact call", () => {
  const file = "main.typ";
  for (const call of ["#lorem(10)", "#custom(nested(2))", "#custom[title][nested [body]]", "#lib.custom(1)[body]"]) {
    const source = "Before " + call + " after";
    const jump = { file, from: 8, to: 7 + call.length };
    const project = { texts: { [file]: source } };
    const range = typstCallRange(jump, project);
    assert.equal(source.slice(range.from, range.to), call);
    assert.equal(source.slice(0, range.from) + source.slice(range.to), "Before  after");
    assert.deepEqual(typstCallRange(range, project), range);
  }
});

test("partial calls, other expressions and non-Typst targets keep their exact spans", () => {
  for (const [file, source, to] of [
    ["main.typ", "#lorem(10)", 6],
    ["main.typ", "#lorem(10).first()", 10],
    ["main.typ", "#value", 6],
    ["main.md", "#lorem(10)", 10],
  ]) {
    const jump = { file, from: 1, to };
    assert.equal(typstCallRange(jump, { texts: { [file]: source } }), jump);
  }
});

test("a leading Typst call owns a caret before its hash with or without following prose", () => {
  const file = "main.typ";
  const generated = { length: 3 };
  const run = { file, start: 0, end: 3, from: 1, to: 10, origin: "transformed" };
  const runs = new Map([[generated, [run]]]);
  const p = { firstChild: generated, lastChild: generated, textContent: "abc" };
  const doc = { querySelectorAll: () => [p] };
  const edges = source => typstEdges(doc, runs, { main: file, texts: { [file]: source } });
  assert.deepEqual(edges("#lorem(10)").get(p), { before: 0, after: 10 });
  p.lastChild = { length: 5 };
  assert.deepEqual(edges("#lorem(10) more").get(p), { before: 0 });
  runs.set({}, [{ ...run }]);
  assert.equal(edges("#lorem(10) more").size, 0);
});

test("a mapped title anchors the whole Typst call while duplicate body text stays protected", () => {
  const file = "main.typ";
  const call = "#assumption[Independence][\n  Suppose that $X$ is observed.\n  + Units are independent.\n]";
  const source = "Independence\n\n  " + call + "\nMore";
  const project = { main: file, texts: { [file]: source } };
  const from = source.indexOf("#assumption");
  const title = { file, from: from + "#assumption[".length, to: source.indexOf("]"), start: 4, editable: true };
  const body = { file, from: source.indexOf("Suppose"), to: source.indexOf("$"), start: 0, editable: false };
  const node = {}, runs = new Map([[node, [title]], [{}, [body]], [{}, [body]]]);
  const targets = typstCallTargets(project, runs);
  assert.equal(targets.size, 1);
  assert.deepEqual(targets.get(node), [{ file, from, to: from + call.length, raw: call, start: 4, sourceObject: "typst-call" }]);
  assert.equal(body.editable, false);
  for (const patch of [{ editable: false }, { inlineCode: true }, { from: 0 }, { file: "other.typ" }]) {
    assert.equal(typstCallTargets(project, new Map([[node, [{ ...title, ...patch }]]])).size, 0);
  }
  assert.equal(typstCallTargets({ main: file, texts: { [file]: source.slice(0, source.lastIndexOf("]")) } }, runs).size, 0);
});
