import assert from "node:assert/strict";
import test from "node:test";
import { mapAdditionalInsertEdit, insertStartAfterEdits, insertResultSelection } from "../../src/lib/insert-plan.js";
import { toLf } from "../../src/lib/line-endings.js";

test("additional Insert edits rebase through unchanged text", () => {
  const snapshot = "abc old xyz";
  const current = "abc changes xyz";
  assert.deepEqual(mapAdditionalInsertEdit({ from: 1, to: 2, insert: "B" }, snapshot, current),
    { from: 1, to: 2, insert: "B" });
  assert.deepEqual(mapAdditionalInsertEdit({ from: 9, to: 11, insert: "YZ" }, snapshot, current),
    { from: 13, to: 15, insert: "YZ" });
  assert.equal(mapAdditionalInsertEdit({ from: 4, to: 4, insert: "!" }, snapshot, current), null);
  assert.equal(mapAdditionalInsertEdit({ from: 7, to: 7, insert: "!" }, snapshot, current), null);
  assert.equal(mapAdditionalInsertEdit({ from: 1, to: 9, insert: "replacement" }, snapshot, current), null);
  assert.equal(mapAdditionalInsertEdit({ from: 5, to: 5, insert: "!" }, snapshot, current), null);
  assert.equal(mapAdditionalInsertEdit({ from: 1, to: 9, insert: "" }, snapshot, current), null);
  assert.deepEqual(mapAdditionalInsertEdit({ from: 4, to: 7, insert: "new" }, snapshot, snapshot),
    { from: 4, to: 7, insert: "new" });
  assert.equal(mapAdditionalInsertEdit({ from: 7, to: 12, insert: "!" }, snapshot, snapshot), null);
});

test("additional Insert edits reject a change that could slide through repeated text", () => {
  const snapshot = "left aaaa right";
  const replacement = { from: 6, to: 7, insert: "X" };
  assert.equal(mapAdditionalInsertEdit(replacement, snapshot, "left aaaaa right"), null);
  assert.equal(mapAdditionalInsertEdit(replacement, snapshot, "left aaa right"), null);
  assert.deepEqual(mapAdditionalInsertEdit({ from: 1, to: 3, insert: "X" }, snapshot, "left aaaaa right"),
    { from: 1, to: 3, insert: "X" });
  assert.deepEqual(mapAdditionalInsertEdit({ from: 11, to: 13, insert: "X" }, snapshot, "left aaaaa right"),
    { from: 12, to: 14, insert: "X" });
});

test("setup edits shift Insert and the resulting selection keeps its direction", () => {
  const start = insertStartAfterEdits(6, [
    { from: 0, to: 1, insert: "abc" },
    { from: 5, to: 6, insert: "" },
    { from: 6, to: 6, insert: "!" },
    { from: 9, to: 12, insert: "" },
  ]);
  assert.equal(start, 8);
  assert.deepEqual(insertResultSelection(start, "A\r\nB", { anchor: 20, head: 3 }),
    { anchor: 12, head: 11 });
  assert.deepEqual(insertResultSelection(start, "A\r\nB", { anchor: 20, head: 3 }, toLf),
    { anchor: 11, head: 10 });
  assert.deepEqual(insertResultSelection(start, "A\r\nB", { anchor: -1 }, toLf),
    { anchor: 8, head: 11 });
});
