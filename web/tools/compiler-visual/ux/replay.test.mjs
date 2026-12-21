import assert from "node:assert/strict";
import { test } from "node:test";
import { replay, validateRecording } from "./replay.mjs";

const recording = steps => ({
  version: 1,
  id: "example-edit",
  format: "markdown",
  body: "A rose 🌹",
  expected: "A rose 🥀",
  steps,
});

test("accepts reverse UTF-16 selection, editing actions and literal source", () => {
  const valid = recording([
    ["select", "🌹", 2, 0, 0],
    ["type", "🥀"],
    ["key", "Control+Shift+z"],
    ["button", "Bold"],
    ["heading", "h2"],
    ["overlay", 0, "[rose](old)", "[rose](new)"],
    ["overlay", 0, "[rose](new)", null],
    ["wait", 5000],
  ]);
  assert.equal(validateRecording(valid), valid);
});

test("rejects invalid recording metadata", () => {
  const good = recording([["wait", 0]]);
  for (const patch of [
    { version: "1" },
    { id: "../paper" },
    { id: "paper\n" },
    { format: "md" },
    { body: null },
    { expected: undefined },
    { run: "arbitrary code" },
    { steps: [] },
  ]) {
    assert.throws(() => validateRecording({ ...good, ...patch }));
  }
});

test("rejects malformed steps and disallowed commands", () => {
  for (const step of [
    ["select", "", 0, 0, 0],
    ["select", "🌹", 3, 0, 0],
    ["select", "x", 0, 1, -1],
    ["type", ""],
    ["type", "text", "extra"],
    ["key", "Control+v"],
    ["key", "Meta+x"],
    ["key", "Control+l"],
    ["key", "Alt+F4"],
    ["button", { selector: ".button" }],
    ["heading", 'h2"] *[data-block-style="h2'],
    ["overlay", ".pmv2-link-source", "old", "new"],
    ["overlay", 0, "old", 42],
    ["paragraph", "", true],
    ["paragraph", "A rose", "visible"],
    ["paragraph", "A rose", true, "extra"],
    ["wait", 5001],
    ["evaluate", "arbitrary code"],
    [],
    null,
  ]) {
    assert.throws(() => validateRecording(recording([["wait", 0], step])), /step 2/);
  }
});

test("replay executes actions in order", async () => {
  const calls = [];
  const methods = ["select", "type", "key", "button", "heading", "wait"];
  const env = Object.fromEntries(methods.map(method => [
    method, async (...args) => calls.push([method, ...args]),
  ]));
  const steps = [
    ["select", "rose", 0, 4, 1], ["type", "violet"], ["key", "Enter"],
    ["button", "Italic"], ["heading", "h2"], ["wait", 100],
  ];
  await replay(env, steps);
  assert.deepEqual(calls, steps);
  await assert.rejects(replay(env, [["type", "foo"], ["evaluate", "bar"]]), /step 2/);
  assert.deepEqual(calls, steps, "An invalid recording must not replay any steps");
});

test("overlay checks the original textarea value before applying or cancelling", async () => {
  const calls = [];
  const field = {
    inputValue: async () => "first\nsecond",
    fill: async value => calls.push(["fill", value]),
  };
  const dialog = {
    locator(selector) {
      if (selector === "textarea") return field;
      return { click: async () => calls.push(["click", selector]) };
    },
    waitFor: async options => calls.push(["wait", options]),
  };
  const env = {
    paper: {
      locator(selector) {
        assert.equal(selector, ".pmv2-link-source, .pmv2-figure-source");
        return { nth: position => ({ click: async () => calls.push(["open", position]) }) };
      },
    },
    page: {
      locator(selector) {
        assert.equal(selector, "dialog.pmv2-source-overlay[open]");
        return dialog;
      },
    },
  };
  await replay(env, [
    ["overlay", 1, "first\r\nsecond", "new"],
    ["overlay", 0, "first\nsecond", null],
  ]);
  await assert.rejects(
    replay(env, [["overlay", 2, "wrong source", "never written"]]),
    /step 1 \(overlay\).*wrong range/s,
  );
  assert.deepEqual(calls, [
    ["open", 1], ["fill", "new"], ["click", '[data-pmv2-object="apply"]'], ["wait", { state: "hidden" }],
    ["open", 0], ["click", '[data-pmv2-object="cancel"]'], ["wait", { state: "hidden" }],
    ["open", 2],
  ]);
});

test("paragraph matches literal whole text and waits for visibility or detachment", async () => {
  const calls = [];
  const content = "Report [draft].*";
  const paper = {
    locator(selector) {
      assert.equal(selector, "p");
      return {
        filter({ hasText }) {
          assert.equal(hasText.test(content), true);
          assert.equal(hasText.test("Report d appended"), false);
          assert.equal(hasText.test("Before " + content), false);
          assert.equal(hasText.test(content + "\n"), false);
          return { waitFor: async options => calls.push(options) };
        },
      };
    },
  };
  await replay({ paper }, [["paragraph", content, true], ["paragraph", content, false]]);
  assert.deepEqual(calls, [{ state: "visible" }, { state: "detached" }]);
});
