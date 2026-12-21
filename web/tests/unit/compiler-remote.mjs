import assert from "node:assert/strict";
import test from "node:test";
import { ChangeSet } from "@codemirror/state";
import { remoteRanges } from "../../src/lib/compiler-visual/remote.js";

test("remote source edits preserve only the original untouched run, including UTF-16 offsets", () => {
  const before = "echo\n\necho\n\necho";
  const after = "📝 echo\n\necho\n\nend";
  const changes = ChangeSet.of([{ from: 0, insert: "📝 " }, { from: 12, to: 16, insert: "end" }], before.length);
  const map = remoteRanges(before, after, changes);
  assert.deepEqual(map(6, 10), { from: 9, to: 13 });
  assert.deepEqual(map(8, 8), { from: 11, to: 11 });
  assert.equal(map(0, 4), null);
  assert.equal(map(12, 16), null);
  assert.equal(map(6, 16), null);
});

test("replacements, endpoint insertions and stale deltas cannot grant editing ownership", () => {
  const before = "one two";
  const replacement = ChangeSet.of({ from: 0, to: 3, insert: "one" }, before.length);
  assert.equal(remoteRanges(before, before, replacement)(0, 3), null);
  const insert = ChangeSet.of({ from: 3, insert: "!" }, before.length);
  const map = remoteRanges(before, "one! two", insert);
  assert.equal(map(0, 3), null);
  assert.equal(map(3, 3), null);
  assert.equal(remoteRanges(before, "one? two", insert), null);
  assert.equal(remoteRanges(before, "one! new", insert), null);
  assert.equal(remoteRanges(before, "one! two", null), null);
});
