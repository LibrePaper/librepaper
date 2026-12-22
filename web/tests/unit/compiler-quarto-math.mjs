import assert from "node:assert/strict";
import test from "node:test";
import { mathRange } from "../../src/lib/compiler-visual/math.js";

const file = "paper.qmd";
function resolve(source, tex, left = true, right = true) {
  const from = source.indexOf("$");
  const to = source.length;
  return mathRange({ file, from, to, tex, left, right }, { texts: { [file]: source } });
}

test("Q2 inline and display math use the exact rendered TeX payload", () => {
  for (const [source, tex] of [["$x + 1$", "x + 1"], ["$$\nx + 1\n$$", "\nx + 1\n"]]) {
    const range = resolve(source, tex);
    assert.deepEqual(range, { file, from: 0, to: source.length });
  }
});

test("Q2 math permits surrounding whitespace and escaped dollars in payload", () => {
  const source = "  $\\text{cost: \\$5}$  ";
  const range = mathRange({ file, from: 0, to: source.length, tex: "\\text{cost: \\$5}", left: true, right: true }, { texts: { [file]: source } });
  assert.deepEqual(range, { file, from: 2, to: source.length - 2 });
});

test("Q2 math rejects ambiguous formulas, missing anchors, and payload mismatches", () => {
  assert.equal(resolve("$x$ + $y$", "x"), null);
  assert.equal(resolve("$x$", "x", false, true), null);
  assert.equal(resolve("$x$", "y"), null);
});
