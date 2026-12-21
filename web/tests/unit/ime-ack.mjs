import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createImeHost } from "../../src/lib/prosemirror-shared/ime.js";

const insert = (baseSource, text) => ({
  baseSource,
  source: baseSource + text,
  changes: [{ from: baseSource.length, to: baseSource.length, expected: "", insert: text }],
});

test("consecutive IME host edits return authoritative acknowledgments", () => {
  let revision = 0;
  const ime = createImeHost({ source: "", accept: ({ source }) => ({ source, revision: ++revision }) });
  assert.deepEqual(ime.change(insert("", "a")), { source: "a", revision: 1 });
  assert.deepEqual(ime.change(insert("a", "b")), { source: "ab", revision: 2 });
  assert.equal(ime.getSource(), "ab");
  assert.equal(ime.change(insert("a", "x")), false);
  assert.equal(revision, 2);
});

for (const { name, result, accepted } of [
  { name: "applied revision", result: { source: "aあ", revision: 1 }, accepted: true },
  { name: "legacy success", result: true, accepted: true },
  { name: "mismatched source", result: { source: "a", revision: 1 }, accepted: false },
  { name: "invalid revision", result: { source: "aあ", revision: 0.5 }, accepted: false },
]) {
  test(`IME host validates ${name} for ordinary edits`, () => {
    const ime = createImeHost({ source: "a", accept: () => result });
    assert.equal(ime.change(insert("a", "あ")), accepted ? result : false);
    assert.equal(ime.getSource(), accepted ? "aあ" : "a");
  });

  test(`IME composition validates ${name} after compositionend`, async () => {
    const host = new EventTarget();
    let visualSource = "a";
    const published = [], rejected = [];
    const editor = {
      getSource: () => visualSource,
      getSourceSelection: () => ({ anchor: visualSource.length, head: visualSource.length }),
      captureTypingStyle: () => null,
      setSource: next => { visualSource = next; },
    };
    const ime = createImeHost({
      source: "a",
      format: "markdown",
      editor: () => editor,
      accept: plan => { published.push(plan); return result; },
      reject: record => rejected.push(record),
    });
    const detach = ime.attach(host);
    try {
      host.dispatchEvent(new Event("compositionstart"));
      assert.equal(ime.change(insert("a", "あ")), true);
      visualSource = "aあ";
      assert.equal(ime.getSource(), "a");
      assert.deepEqual(published, []);
      host.dispatchEvent(new Event("compositionend"));
      await wait(0);
      assert.equal(published.length, 1);
      assert.equal(published[0].source, "aあ");
      assert.equal(published[0].isolateUndo, true);
      assert.equal(ime.getSource(), accepted ? "aあ" : "a");
      assert.equal(visualSource, ime.getSource());
      assert.equal(rejected.length, accepted ? 0 : 1);
    } finally {
      detach();
    }
  });
}
