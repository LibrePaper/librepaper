import assert from "node:assert/strict";
import test from "node:test";
import { manuscriptSpanRanges } from "./manuscript-span-ranges.mjs";

test("legacy ranges retain source offsets across CRLF and blank lines", () => {
  const ranges = manuscriptSpanRanges("One\r\n\r\nTwo\n", [[1, 3]]);
  assert.deepEqual(ranges.map(({ lineNo, from, to, offset }) => [lineNo, from, to, offset]), [[1, 0, 3, 0], [3, 0, 3, 7]]);
});
test("independent slices are exclusive UTF-16 spans, sorted without overlap", () => {
  const ranges = manuscriptSpanRanges("a😀bc", [[1, 1, 3, 5], [1, 1, 0, 3]]);
  assert.deepEqual(ranges.map(range => range.line.slice(range.from, range.to)), ["a😀", "bc"]);
});
for (const spans of [
  [], [[1]], [[1, 1, 0]], [[1, 1, 0, 1, 2]], [[0, 1]], [[2, 1]], [[1, 3]],
  [[1.5, 2]], [[1, 1, -1, 2]], [[1, 1, 0, 99]], [[1, 1, 3, 2]], [[1, 1, 0, 0]],
  [[1, 2, 0, 1]], [[1, 1, 1, 2]], [[1, 1, 2, 3]], [[1, 1], [1, 1, 0, 1]],
  [[1, 1, 0, 3], [1, 1, 1, 4]], [[2, 2]],
]) test(`reject invalid or overlapping annotation ${JSON.stringify(spans)}`, () => {
  assert.throws(() => manuscriptSpanRanges("a😀bc\n", spans));
});
test("slices cannot include a CRLF terminator", () => {
  assert.throws(() => manuscriptSpanRanges("a\r\n", [[1, 1, 0, 2]]));
});
