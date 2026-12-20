import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, UndoManager } from "loro-crdt";
import { visualChangeSet } from "../../src/lib/visual-changes.js";

function setup(before) {
  const doc = new LoroDoc();
  const active = doc.getText("active");
  const other = doc.getText("other");
  active.insert(0, before);
  doc.commit();
  let events = [];
  doc.subscribe((batch) => { events = batch.events; });
  return { doc, active, other, events: () => events };
}

function edits(changes) {
  assert.ok(changes);
  const result = [];
  changes.iterChanges((from, to, _fromAfter, _toAfter, insert) => {
    result.push({ from, to, insert: insert.toString() });
  });
  return result;
}

test("maps disjoint Loro edits in UTF-16 source coordinates", () => {
  const before = "a🙂bcd";
  const { doc, active, other, events } = setup(before);
  active.insert(5, "!");
  active.delete(1, 2);
  active.insert(1, "🚀");
  other.insert(0, "another file");
  doc.getMap("metadata").set("title", "renamed");
  doc.commit();
  const after = active.toString();
  assert.equal(after, "a🚀bc!d");
  assert.deepEqual(edits(visualChangeSet(events(), active.id, before, after)), [
    { from: 1, to: 3, insert: "🚀" },
    { from: 5, to: 5, insert: "!" },
  ]);
});

test("maps one disjoint Loro delta split across active text events", () => {
  const before = "abcd";
  const { doc, active, events } = setup(before);
  active.insert(3, "Y");
  active.insert(1, "X");
  doc.commit();

  const event = events().find((event) => event.target === active.id);
  assert.equal(event?.diff.type, "text");
  const delta = event.diff.diff;
  assert.ok(delta.length > 2);
  const fragments = [delta.slice(0, 2), delta.slice(2)].map((diff) => ({
    ...event,
    diff: { type: "text", diff },
  }));
  assert.deepEqual(edits(visualChangeSet(fragments, active.id, before, active.toString())), [
    { from: 1, to: 1, insert: "X" },
    { from: 3, to: 3, insert: "Y" },
  ]);
});

test("ignores metadata and text events for other files", () => {
  const { doc, active, other, events } = setup("active");
  other.insert(0, "another file");
  doc.getMap("metadata").set("title", "renamed");
  doc.commit();
  assert.equal(visualChangeSet(events(), active.id, "active", "active"), null);
});

test("maps an UndoManager text delta", () => {
  const { doc, active, events } = setup("one two three");
  const undo = new UndoManager(doc, { mergeInterval: 0 });
  active.delete(4, 4);
  doc.commit();
  const before = active.toString();
  assert.equal(undo.undo(), true);
  assert.deepEqual(edits(visualChangeSet(events(), active.id, before, active.toString())), [
    { from: 4, to: 4, insert: "two " },
  ]);
});

test("falls back for stale source and repeated active text events", () => {
  const { doc, active, events } = setup("abc");
  active.insert(2, "!");
  doc.commit();
  const first = events();
  assert.equal(visualChangeSet(first, active.id, "axc", "ab!c"), null);
  assert.equal(visualChangeSet(first, active.id, "a", "ab!c"), null);

  active.insert(0, "?");
  doc.commit();
  assert.equal(visualChangeSet([...first, ...events()], active.id, "abc", "?ab!c"), null);
});

test("maps changes while the previous source snapshot is unavailable", () => {
  const { doc, active, other, events } = setup("a🙂bcd");
  active.delete(1, 2);
  active.insert(3, "!");
  other.insert(0, "another file");
  doc.commit();

  for (const before of [null, undefined]) {
    const changes = visualChangeSet(events(), active.id, before, active.toString());
    assert.deepEqual(edits(changes), [
      { from: 1, to: 3, insert: "" },
      { from: 5, to: 5, insert: "!" },
    ]);
    assert.equal(changes.length, 6);
  }
  assert.equal(visualChangeSet(events(), active.id, null, "a?"), null);
  assert.equal(visualChangeSet(events(), "different file", null, active.toString()), null);
});
