import assert from "node:assert/strict";
import test from "node:test";
import { createTrialHistory } from "./trial-history.js";
const insert = (history, at, text, time, isolateUndo = false) => history.commit({ baseSource: history.source,
  source: history.source.slice(0, at) + text + history.source.slice(at),
  changes: [{ from: at, to: at, expected: "", insert: text }], isolateUndo }, time);

test("adjacent typing groups with exact source and caret restoration", () => {
  const history = createTrialHistory("Before after.");
  history.selection({ anchor: 7, head: 7 });
  assert.equal(insert(history, 7, "a", 100), true);
  assert.equal(insert(history, 8, "b", 200), true);
  const undo = history.move("undo");
  assert.equal(undo.source, "Before after.");
  assert.equal(undo.selection.head, 7);
  const redo = history.move("redo");
  assert.equal(redo.source, "Before abafter.");
  assert.equal(redo.selection.head, 9);
});
test("history boundaries, redo invalidation and stale plan rejection", () => {
  const history = createTrialHistory("abc");
  insert(history, 1, "x", 100);
  insert(history, 2, "y", 800);
  assert.equal(history.move("undo").source, "axbc");
  assert.equal(history.commit({ baseSource: "abc", source: "bad", changes: [] }), false);
  assert.equal(history.source, "axbc");
  insert(history, 2, "z", 900, true);
  assert.equal(history.move("redo"), null);
  assert.equal(history.move("undo").source, "axbc");
});
test("bounded history retains only recent independent gestures", () => {
  const history = createTrialHistory("abc", 2);
  for (let index = 0; index < 3; index++) insert(history, 1, "x", index * 1000, true);
  assert.equal(history.move("undo").source, "axxbc");
  assert.equal(history.move("undo").source, "axbc");
  assert.equal(history.move("undo"), null);
});

test("validating a source-inspector plan does not advance history before installation", () => {
  const history = createTrialHistory("abc");
  const plan = { baseSource: "abc", source: "xyz", isolateUndo: true,
    changes: [{ from: 0, to: 3, expected: "abc", insert: "xyz" }] };
  assert.equal(history.canCommit(plan), true);
  assert.equal(history.source, "abc");
  assert.equal(history.peek("undo"), null);
  // A failed/deferred editor installation never calls commit.
  assert.equal(history.move("undo"), null);
  assert.equal(history.commit(plan), true);
  assert.equal(history.peek("undo").source, "abc");
  assert.equal(history.source, "xyz", "peeking does not consume history");
});
