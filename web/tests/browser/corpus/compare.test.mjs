import assert from "node:assert/strict";
import test from "node:test";

import { overlap } from "./compare.mjs";

test("text metrics report preview recall", () => {
  assert.deepEqual(overlap("one two three", "one two"), { recall: 1, precision: 2 / 3, text: { visualWords: 3, previewWords: 2, matchedWords: 2 } });
});

test("text metrics report visual precision and repeated words", () => {
  assert.deepEqual(overlap("one two", "one one three"), { recall: 1 / 3, precision: 1 / 2, text: { visualWords: 2, previewWords: 3, matchedWords: 1 } });
});
