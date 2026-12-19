import assert from "node:assert/strict";
import { debounce, DEBOUNCE_MIN, DEBOUNCE_MAX } from "../../src/lib/latex.js";

assert.equal(debounce(), DEBOUNCE_MAX, "PDF keeps the conservative default");
assert.equal(debounce(0), DEBOUNCE_MIN, "HTML without a completed compile uses the minimum pause");
assert.equal(debounce(100), DEBOUNCE_MIN, "the pause is clamped to its minimum");
assert.equal(debounce(900), 900, "a measured HTML compile duration becomes the pause");
assert.equal(debounce(2000), DEBOUNCE_MAX, "the pause is clamped to its maximum");
