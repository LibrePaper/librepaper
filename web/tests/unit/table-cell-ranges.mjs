import assert from "node:assert/strict";
import test from "node:test";
import { cellList } from "../../src/lib/pipe-tables.js";

test("pipe table ranges map source rows and columns to cell text", () => {
  const source = "| A | B |\n| --- | --- |\n| C | D |";
  assert.deepEqual(cellList(source).map(({ row, col, from, to }) => ({
    row, col, text: source.slice(from, to),
  })), [
    { row: 0, col: 0, text: "A" },
    { row: 0, col: 1, text: "B" },
    { row: 2, col: 0, text: "C" },
    { row: 2, col: 1, text: "D" },
  ]);
});
