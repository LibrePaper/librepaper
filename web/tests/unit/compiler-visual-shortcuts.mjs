import assert from "node:assert/strict";
import test from "node:test";
import { visualShortcuts } from "../../src/lib/compiler-visual/shortcuts.js";

function press(key, code, modifiers = {}) {
  return {
    key, code, ...modifiers,
    preventDefault() {},
    stopPropagation() {},
  };
}

test("Visual keyboard shortcuts route list and heading commands", () => {
  const calls = [];
  const handler = visualShortcuts(command => {
    calls.push(command);
    return true;
  });
  const view = { state: {} };
  assert.equal(handler(view, press("7", "Digit7", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(handler(view, press("8", "Digit8", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(handler(view, press("1", "Digit1", { ctrlKey: true, altKey: true })), true);
  assert.deepEqual(calls, ["ordered", "bullet", "h1"]);
});
