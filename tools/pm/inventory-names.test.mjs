import test from "node:test";
import assert from "node:assert/strict";
import { typstGlyphCoverage } from "./inventory-names.mjs";

test("Typst glyph coverage distinguishes aliases, control rows, and map failures", () => {
  const symbolRows = [
    { row: 2, path: "sym.arrow", character: "→", module: "sym" },
    { row: 3, path: "sym.right-arrow", character: "→", module: "sym" },
    { row: 4, path: "emoji.sample", character: "🧪", module: "emoji" },
    { row: 5, path: "sym.control.test", character: "\u200b", module: "sym.control" },
    { row: 6, path: "sym.missing", character: "★", module: "sym" },
    { row: 7, path: "sym.wrong", character: "☆", module: "sym" },
    { row: 8, path: "arrow", character: "→", module: "" },
  ];
  const result = typstGlyphCoverage({
    symbolRows,
    map: new Map([["#sym.arrow", "→"], ["#sym.right-arrow", "→"], ["#emoji.sample", "🧪"], ["#sym.wrong", "★"]]),
    details: true,
  });

  assert.equal(result.sourceRows, 7);
  assert.equal(result.aliasRowCount, 1);
  assert.equal(result.coveredCount, 3);
  assert.equal(result.aliasGlyphCount, 1);
  assert.equal(result.unsupportedCount, 1);
  assert.equal(result.missingCount, 1);
  assert.equal(result.wrongCount, 1);
  assert.deepEqual(result.missing.map(entry => entry.name), ["#sym.missing"]);
  assert.deepEqual(result.wrong.map(entry => [entry.name, entry.expected, entry.actual]), [["#sym.wrong", "☆", "★"]]);
  assert.equal(result.unsupported[0].name, "#sym.control.test");
});

test("Typst glyph summary omits per-entry detail unless requested", () => {
  const result = typstGlyphCoverage({
    symbolRows: [{ row: 2, path: "sym.arrow", character: "→", module: "sym" }],
    map: new Map([["#sym.arrow", "→"]]),
  });
  assert.equal(result.coveredCount, 1);
  assert.equal("missing" in result, false);
});
