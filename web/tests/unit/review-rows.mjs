import test from "node:test";
import assert from "node:assert/strict";
import { LoroDoc, LoroText } from "loro-crdt";
import { trackedSplices } from "../../src/lib/track-changes.js";
import { liveChangeRows } from "../../src/lib/reader/review-rows.js";

test("live review rows report lines across files", () => {
  const doc = new LoroDoc();
  const texts = new Map();
  for (const [id, value] of [["a", "aa\nbb\ncc\ndd"], ["b", "one\ntwo\nthree"]]) {
    const text = doc.getMap("files").setContainer(id, new LoroText());
    text.insert(0, value);
    texts.set(id, text);
  }
  doc.commit();
  trackedSplices(doc, "a", [
    { from: 0, to: 0, insert: "Z" },
    { from: 3, to: 3, insert: "Y" },
    { from: 9, to: 9, insert: "X" },
  ], { who: "me", author: "Me" });
  trackedSplices(doc, "b", [{ from: 8, to: 8, insert: "Q" }], { who: "me", author: "Me" });
  doc.commit();
  const rows = liveChangeRows({ doc, pathOf: (file) => file, textOf: (file) => texts.get(file) });
  assert.deepEqual(rows.map((row) => [row.file_id, row.line]).sort(), [["a", 1], ["a", 2], ["a", 4], ["b", 3]]);
});
