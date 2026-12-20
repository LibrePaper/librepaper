import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LoroDoc, LoroText } from "loro-crdt";
import {
  ANCHORS_ORIGIN,
  AnchorIndex,
  MoveMemory,
  createAnchor,
  fragmentRangesFor,
  resolveAnchors,
  statusOf,
} from "../../src/lib/anchors.js";
import { createReviewDecisions } from "../../src/lib/reader/review-decisions.js";
import { createReviewEdits } from "../../src/lib/review-edits.js";
import { CHANGES, resolveFile, trackedSplice } from "../../src/lib/track-changes.js";

const fileId = "f1";
const me = { who: "me", author: "Me" };
const bob = { who: "bob", author: "Bob" };

function review(source) {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer(fileId, new LoroText());
  text.insert(0, source);
  doc.commit();
  const anchors = new AnchorIndex(doc);
  const anchorMemory = new MoveMemory();
  const context = { session: { reviewEdits: createReviewEdits(doc, anchors, anchorMemory) }, mayEdit: true, suggestOnly: false, ownWho: me.who };
  const decisions = createReviewDecisions(context);
  function track({ from, to, insert }, author) {
    const [id] = trackedSplice(doc, fileId, from, to, insert, author);
    doc.commit();
    return { id, file_id: fileId, who: author.who };
  }
  return { doc, text, anchors, anchorMemory, context, decisions, track };
}

test("review decisions use current permissions and settle synchronously", () => {
  const { doc, context, decisions, text, track, anchors } = review("ab");
  const own = track({ from: 0, to: 0, insert: "X" }, me);
  const other = track({ from: 3, to: 3, insert: "Y" }, bob);

  context.mayEdit = false;
  assert.equal(decisions.rejectChanges([own, other]), 0);
  assert.equal(decisions.acceptChange(own), false);
  context.mayEdit = true;
  context.suggestOnly = true;
  assert.equal(decisions.acceptChange(own), false);
  assert.equal(decisions.rejectChange(other), false);
  assert.equal(decisions.rejectChange({ ...other, who: me.who }), false);
  context.ownWho = "";
  assert.equal(decisions.rejectChange(own), false);
  assert.equal(text.toString(), "XabY");
  assert.equal(resolveFile(doc, fileId).changes.length, 2);

  context.ownWho = me.who;
  assert.equal(decisions.rejectChange(own), true);
  assert.equal(text.toString(), "abY");
  assert.equal(anchors.get(fileId).text, "abY");

  context.suggestOnly = false;
  assert.equal(decisions.acceptChange(other), true);
  assert.equal(decisions.acceptChange(other), false);
  assert.equal(decisions.rejectChange(own), false);
  assert.equal(resolveFile(doc, fileId).changes.length, 0);
  assert.equal(text.toString(), "abY");
});

test("bulk rejection settles the owner before its swallowed change", () => {
  const { doc, decisions, text, track, anchors } = review("abcde");
  const swallowed = track({ from: 2, to: 3, insert: "" }, me);
  track({ from: 1, to: 3, insert: "Z" }, bob);
  const owner = { id: resolveFile(doc, fileId).changes.find((change) => change.who === bob.who).id, file_id: fileId };
  const snapshots = [];
  const load = anchors.load.bind(anchors);
  anchors.load = (file) => {
    snapshots.push(text.toString());
    return load(file);
  };

  assert.equal(decisions.rejectChanges([owner, swallowed, swallowed, { id: "gone" }]), 2);
  assert.deepEqual(snapshots, ["abde", "abcde"]);
});

test("the live queue removes only successful decisions, synchronously and once", () => {
  const { context, decisions, track } = review("ab");
  const accepted = track({ from: 0, to: 0, insert: "X" }, me);
  const rejected = track({ from: 3, to: 3, insert: "Y" }, bob);
  const remaining = new Set([accepted.id, rejected.id]);
  context.onDecided = id => assert.equal(remaining.delete(id), true);

  assert.equal(decisions.acceptChange(accepted), true);
  assert.deepEqual([...remaining], [rejected.id]);
  assert.equal(decisions.acceptChange(accepted), false);
  assert.equal(decisions.rejectChanges([rejected, { id: "stale" }]), 1);
  assert.deepEqual([...remaining], []);
});

test("a row for a missing change or the wrong file leaves the document and anchor index alone", () => {
  const { context, decisions, doc, text, track, anchors } = review("ab");
  const change = track({ from: 0, to: 0, insert: "X" }, me);
  const wrongFile = { ...change, file_id: "f2" };
  const before = doc.opCount();
  assert.equal(decisions.acceptChange(wrongFile), false);
  assert.equal(decisions.rejectChanges([{ id: "missing", file_id: fileId }, wrongFile]), 0);
  assert.equal(anchors.has(fileId), false);
  assert.equal(anchors.has("f2"), false);
  assert.equal(doc.opCount(), before);
  assert.equal(text.toString(), "Xab");

  context.session = null;
  assert.equal(decisions.acceptChange(change), false);
  assert.equal(decisions.rejectChange(change), false);
});

test("review decisions leave stale rows alone after the file text is replaced", () => {
  const { context, decisions, doc, track, anchors } = review("abcde");
  const replacement = track({ from: 1, to: 2, insert: "X" }, me);
  const deletion = track({ from: 3, to: 4, insert: "" }, bob);
  const records = doc.getMap(CHANGES).toJSON();
  const decided = [];
  context.onDecided = (id) => decided.push(id);

  const text = doc.getMap("files").setContainer(fileId, new LoroText());
  text.insert(0, "ABCDE");
  doc.commit();
  const before = doc.opCount();

  for (const row of [replacement, deletion]) {
    assert.equal(decisions.acceptChange(row), false);
    assert.equal(decisions.rejectChange(row), false);
  }
  assert.deepEqual(doc.getMap(CHANGES).toJSON(), records);
  assert.deepEqual(decided, []);
  assert.equal(doc.opCount(), before);
  assert.equal(text.toString(), "ABCDE");
  assert.equal(anchors.has(fileId), false);
});

test("rejecting a tracked deletion restores a detached anchor into an uncached file", () => {
  const source = "one two three";
  const { doc, text, anchors, anchorMemory, decisions, track } = review(source);
  createAnchor(doc, fileId, "a1", 4, 7, { exact: "two", prefix: "one ", suffix: " three" });
  doc.commit();
  const previousIndex = new AnchorIndex(doc);
  previousIndex.load(fileId);

  const edit = { from: 4, to: 8, insert: "" };
  const row = track(edit, me);
  const created = resolveFile(doc, fileId).gaps.flatMap((gap) =>
    gap.fragments.map((f) => ({ id: f.id, text: f.text, at: gap.at })),
  );
  const fragments = fragmentRangesFor(source, [edit], created);
  previousIndex.record([{ fileId, edits: [edit], fragments }], anchorMemory);
  doc.commit({ origin: ANCHORS_ORIGIN });
  assert.equal(statusOf(doc, resolveAnchors(doc, fileId)[0]), "pending_deletion");
  assert.equal(anchors.has(fileId), false);

  assert.equal(decisions.rejectChange(row), true);
  assert.equal(text.toString(), source);
  const [anchor] = anchors.get(fileId).anchors;
  assert.equal(statusOf(doc, anchor), "exact");
  assert.deepEqual([anchor.from, anchor.to], [4, 7]);
});

const restorationExamples = JSON.parse(
  readFileSync(new URL("../fixtures/review-restoration.json", import.meta.url), "utf8"),
);

for (const example of restorationExamples) {
  test(`bulk rejection restores the exact UTF-16 comment range for ${example.name}`, () => {
    const { source, from, to, insert, pending_text, anchor_from, anchor_to, exact, prefix, suffix } = example;
    const { doc, text, anchors, anchorMemory, decisions, track } = review(source);
    createAnchor(doc, fileId, "c1", anchor_from, anchor_to, { exact, prefix, suffix });
    doc.commit();
    anchors.load(fileId);

    const edit = { from, to, insert };
    const row = track(edit, me);
    const created = resolveFile(doc, fileId).gaps.flatMap((gap) =>
      gap.fragments.map((fragment) => ({ id: fragment.id, text: fragment.text, at: gap.at })),
    );
    const fragments = fragmentRangesFor(source, [edit], created);
    anchors.record([{ fileId, edits: [edit], fragments }], anchorMemory);
    doc.commit({ origin: ANCHORS_ORIGIN });

    assert.equal(text.toString(), pending_text);
    const [detached] = resolveAnchors(doc, fileId);
    assert.equal(detached.detached, true);
    assert.equal(statusOf(doc, detached), "pending_deletion");

    assert.equal(decisions.rejectChanges([row]), 1);
    assert.equal(text.toString(), source);
    assert.equal(resolveFile(doc, fileId).changes.length, 0);
    const [restored] = anchors.get(fileId).anchors;
    assert.equal(restored.id, "c1");
    assert.equal(restored.detached, false);
    assert.deepEqual([restored.from, restored.to], [anchor_from, anchor_to]);
    assert.equal(statusOf(doc, restored), "exact");
  });
}
