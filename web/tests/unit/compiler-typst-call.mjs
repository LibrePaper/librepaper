import assert from "node:assert/strict";
import test from "node:test";
import { typstCallRange } from "../../src/lib/compiler-visual/typst-edges.js";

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
