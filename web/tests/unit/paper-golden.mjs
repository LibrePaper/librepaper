// Golden test for the paper visual mode: for every tutorial example, the blocks
// the format's adapter splits the main file into, and what the renderer draws
// for each, must match the reviewed snapshot (LaTeX: blocks and counters only).
// After an intended change to splitting or drawing, regenerate the goldens with
// tools/paper-golden.mjs and review the diff.
//
// An edit to docs/examples needs both tools run: tools/paper-golden.mjs and tools/visual-golden.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { EXAMPLES, computeGolden, goldenPath, serialize } from "../../tools/paper-golden.mjs";

const REGENERATE = "run `node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs tools/paper-golden.mjs` from web/, then review the golden diff to check that the change is intended";

const FIELDS = ["kind", "from", "to", "render", "firstLine", "drawn", "lone", "sha", "counters", "appendix", "prelude", "rewritten"];

// The first block that differs, as a message naming the block and the field.
function firstDifference(expected, actual) {
  const count = Math.max(expected.blocks.length, actual.blocks.length);
  for (let i = 0; i < count; i++) {
    const e = expected.blocks[i];
    const a = actual.blocks[i];
    if (!e || !a) {
      const block = e ?? a;
      return `block ${i} ${e ? "is gone" : "is new"}: ${block.kind} ${block.from}-${block.to} "${block.firstLine}"`;
    }
    for (const field of FIELDS) {
      if (JSON.stringify(e[field]) === JSON.stringify(a[field])) continue;
      return `block ${i} (${a.kind} ${a.from}-${a.to} "${a.firstLine}") differs in ${field}\n  expected: ${JSON.stringify(e[field])}\n  actual:   ${JSON.stringify(a[field])}\n  golden block: ${e.kind} ${e.from}-${e.to} "${e.firstLine}"`;
    }
  }
  if (JSON.stringify(expected.header) !== JSON.stringify(actual.header)) {
    return `the header block differs\n  expected: ${JSON.stringify(expected.header)}\n  actual:   ${JSON.stringify(actual.header)}`;
  }
  return null;
}

for (const example of EXAMPLES) {
  test(`paper golden: ${example.dir}`, async () => {
    const file = goldenPath(example);
    assert.ok(existsSync(file), `no golden for ${example.name}; ${REGENERATE}`);
    const stored = readFileSync(file, "utf8");
    const actual = await computeGolden(example);
    if (serialize(actual) === stored) return;
    const detail = firstDifference(JSON.parse(stored), actual) ?? "same blocks, different serialization";
    assert.fail(`${example.dir}/${example.main} (${example.format}): ${detail}\n${REGENERATE}`);
  });
}
