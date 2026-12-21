import assert from "node:assert/strict";
import test from "node:test";
import { typstCallRange, typstEdges } from "../../src/lib/compiler-visual/typst-edges.js";

test("Typst overlay owns the markup hash for an exact call", () => {
  const file = "main.typ";
  for (const call of ["#lorem(10)", "#custom(nested(2))"]) {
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
