import assert from "node:assert/strict";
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
import { resolveFile, trackedSplice } from "../../src/lib/track-changes.js";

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

test("review decisions use current permissions and settle synchronously", async () => {
  const { doc, context, decisions, text, track, anchors } = review("ab");
  const own = track({ from: 0, to: 0, insert: "X" }, me);
  const other = track({ from: 3, to: 3, insert: "Y" }, bob);

  context.mayEdit = false;
  assert.equal(await decisions.rejectChanges([own, other]), 0);
  context.mayEdit = true;
  context.suggestOnly = true;
  await decisions.acceptChange(own);
  await decisions.rejectChange(other);
  context.ownWho = "";
  await decisions.rejectChange(own);
  assert.equal(text.toString(), "XabY");
  assert.equal(resolveFile(doc, fileId).changes.length, 2);

  context.ownWho = me.who;
  const rejected = decisions.rejectChange(own);
  assert.equal(text.toString(), "abY");
  assert.equal(await rejected, undefined);
  assert.equal(anchors.get(fileId).text, "abY");

  context.suggestOnly = false;
  assert.equal(await decisions.acceptChange(other), undefined);
  assert.equal(resolveFile(doc, fileId).changes.length, 0);
  assert.equal(text.toString(), "abY");
});

test("bulk rejection settles the owner before its swallowed change", async () => {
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

  assert.equal(await decisions.rejectChanges([owner, swallowed]), 2);
  assert.deepEqual(snapshots, ["abde", "abcde"]);
});

test("rejecting a tracked deletion restores a detached anchor into an uncached file", async () => {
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

  await decisions.rejectChange(row);
  assert.equal(text.toString(), source);
  const [anchor] = anchors.get(fileId).anchors;
  assert.equal(statusOf(doc, anchor), "exact");
  assert.deepEqual([anchor.from, anchor.to], [4, 7]);
});
