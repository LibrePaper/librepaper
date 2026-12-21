import assert from "node:assert/strict";
import test from "node:test";
import { sourceTask, taskEdit } from "../../src/lib/compiler-visual/tasks.js";

test("a projected task anchors to a verified marker or the text immediately after it", () => {
  const source = "🌊\r\n- [X] Same\r\n- [ ] Same";
  const exact = source.indexOf("Same");
  const task = sourceTask(source, exact, false, null);
  assert.deepEqual(task, { box: "X", boxAt: exact - 3 });
  assert.equal(sourceTask(source, exact + 1, false, null), null);
  assert.deepEqual(sourceTask(source, exact - 4, false, ["[X] ", "X"]), task);
  assert.equal(sourceTask(source, exact - 4, false, ["[x] ", "x"]), null);
  const other = sourceTask(source, source.lastIndexOf("Same"), false, null);
  assert.notEqual(other.boxAt, task.boxAt);
});

test("TeX tasks require an item prefix and only write the box character", () => {
  const source = String.raw`  \item{} [x] Text`;
  const from = source.indexOf("[");
  assert.deepEqual(sourceTask(source, from, true, ["[x] ", "x"]), { boxAt: from + 1, box: "x" });
  assert.equal(sourceTask(source, from, false, ["[x] ", "x"]), null);
  const target = { from, to: from + 3, box: "x" };
  assert.deepEqual(taskEdit(source, target), { from: from + 1, to: from + 2, insert: " ", expected: "x" });
  assert.equal(taskEdit(source.replace("[x]", "[ ]"), target), null);
});
