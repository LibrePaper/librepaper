import test from "node:test";
import assert from "node:assert/strict";
import { selectionSnapshot, sameVisualSelection } from "../../src/lib/editor-selection.js";

test("selection snapshots preserve caret and backward direction", () => {
  const caret = selectionSnapshot({ file: "f", textBinding: "t", mountToken: 1, revision: 0, ranges: [{ anchor: 4, head: 4 }] });
  assert.equal(caret.from, 4);
  assert.equal(caret.to, 4);
  const backwards = selectionSnapshot({ file: "f", textBinding: "t", mountToken: 1, revision: 0, ranges: [{ anchor: 9, head: 3 }] });
  assert.equal(backwards.direction, "backward");
  assert.deepEqual([backwards.from, backwards.to], [3, 9]);
});

test("visual selection rejects a stale parse mount or revision", () => {
  const captured = { mountToken: 3, textBinding: "text-id", anchor: 7, head: 2, revision: 4 };
  assert.equal(sameVisualSelection({ ...captured }, captured), true);
  assert.equal(sameVisualSelection({ ...captured, mountToken: 4 }, captured), false);
  assert.equal(sameVisualSelection({ ...captured, revision: 5 }, captured), false);
});
