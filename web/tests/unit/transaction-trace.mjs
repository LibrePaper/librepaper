import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { LoroDoc, LoroText } from "loro-crdt";
import { LoroSyncPluginValue, loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";
import {
  ANCHORS_ORIGIN,
  AnchorIndex,
  MoveMemory,
  createAnchor,
  resolveAnchors,
} from "../../src/lib/anchors.js";
import {
  commitBoundAnchors,
  commitBoundTracking,
  readEditSnapshot,
  submitEditTransaction,
} from "../../src/lib/edit-transactions.js";
import { planCommentAnchorFollowing } from "../../src/lib/comment-anchor-following.js";
import {
  planEditBatches,
  plannedWrite,
  resolveFile,
  writePlanned,
} from "../../src/lib/track-changes.js";

const FILE = "draft";
const SOURCE = "one two three";
const AUTHOR = { who: "author", author: "Author" };

function fixture() {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer(FILE, new LoroText());
  text.insert(0, SOURCE);
  createAnchor(doc, FILE, "comment", 4, 7, { exact: "two", prefix: "one ", suffix: " three" });
  doc.commit();

  const index = new AnchorIndex(doc);
  index.load(FILE);
  const memory = new MoveMemory();
  const commits = [];
  doc.subscribe(({ origin, by }) => {
    commits.push({ origin, by, ...snapshot(doc, text) });
  });
  return { doc, text, index, memory, commits };
}

// Compare resolved positions and content. The persisted IDs and wall time can
// differ between runs, but the anchor must point at the fragment we just made.
function snapshot(doc, text) {
  const { changes, gaps } = resolveFile(doc, FILE);
  const anchors = resolveAnchors(doc, FILE);
  const fragmentsById = new Map(gaps.flatMap(({ at, fragments }) =>
    fragments.map(({ id, text }) => [id, { at, text }])));
  return {
    source: text.toString(),
    changes: changes.map(({ who, from, to }) => ({ who, from, to })),
    gaps: gaps.map(({ at, fragments }) => ({ at, deleted: fragments.map(({ text }) => text) })),
    anchors: anchors.map(({ id, from, to, detached, exact, fragment }) => ({
      id, from, to, detached, exact,
      fragment: fragment === null ? null : fragmentsById.get(fragment) ?? "missing",
    })),
  };
}

function legacyUpdate({ doc, text, index, memory }, transactions) {
  const before = resolveFile(doc, FILE);
  const binding = new LoroSyncPluginValue({ state: transactions.at(-1).state }, doc, () => text);
  try {
    binding.update({ docChanged: true, transactions });
  } finally {
    binding.destroy();
  }

  // These are the former tracking and anchor plugins' post-binding phases for
  // tracked edits. Keep the ordering and transaction selection independent of
  // the new coordinator.
  const steps = transactions.filter((transaction) => transaction.docChanged
    && transaction.annotation(loroSyncAnnotation) === undefined).map((transaction) => {
    const edits = [];
    transaction.changes.iterChanges((from, to, _from, _to, insert) => {
      edits.push({ from, to, insert: insert.toString() });
    });
    return { before: transaction.startState.doc.toString(), edits };
  });
  if (!steps.length) return;
  const result = planEditBatches(before, steps, AUTHOR, {
    run: null, untracked: false, now: 1, mintId: () => crypto.randomUUID(),
  });
  writePlanned(doc, FILE, plannedWrite(before, result.state, result.touched));
  doc.commit();

  const created = resolveFile(doc, FILE).gaps.flatMap(({ at, fragments }) =>
    fragments.map(({ id, text }) => ({ id, text, at })));
  const planned = planCommentAnchorFollowing(steps, () => steps[0].before, () => created);
  index.record([{ fileId: FILE, ...planned }], memory);
  doc.commit({ origin: ANCHORS_ORIGIN });
}

const EDITS = [{ from: 4, to: 7, insert: "" }, { from: 13, to: 13, insert: "!" }];

function proposedEdit(live) {
  return {
    file: live.file,
    baseRevision: live.revision,
    baseSource: live.source,
    source: "one  three!",
    changes: EDITS.map((edit) => ({ ...edit, expected: live.source.slice(edit.from, edit.to) })),
  };
}

function editTarget({ doc, index, memory }, readRevision) {
  return {
    readSnapshot: () => readEditSnapshot(doc, FILE, "draft.md", readRevision()),
    anchors: index,
    anchorMemory: memory,
    tracked: true,
    me: AUTHOR,
    schedulePrune: () => {},
  };
}

test("shared transaction matches the CodeMirror source, tracking and anchor commits", () => {
  const previous = fixture();
  const shared = fixture();
  const start = EditorState.create({ doc: SOURCE });
  legacyUpdate(previous, [start.update({ changes: EDITS })]);

  const target = editTarget(shared, () => shared.doc.opCount());
  const plan = proposedEdit(target.readSnapshot());
  const selection = { anchor: 5, head: 3 };
  const result = submitEditTransaction(plan, { ...target, selection });
  assert.equal(result.accepted, true);
  assert.deepEqual(result.selection, selection);
  assert.equal(result.snapshots[0].revision, shared.doc.opCount());
  assert.ok(result.snapshots[0].revision > plan.baseRevision);
  assert.deepEqual(shared.commits, previous.commits);
  assert.deepEqual(shared.commits.map(({ origin }) => origin), ["", "", ANCHORS_ORIGIN]);
  assert.deepEqual(shared.commits.at(-1).anchors[0].fragment, { at: 4, text: "two" });
  assert.equal(shared.text.toString(), "one  three!");
});

test("a stale transaction writes no source, tracking records or anchors", () => {
  const shared = fixture();
  let revision = 0;
  const target = editTarget(shared, () => revision);
  const plan = proposedEdit(target.readSnapshot());
  // An intervening update can invalidate a proposal even if its text returns
  // to the same value.
  revision += 1;
  const before = snapshot(shared.doc, shared.text);
  assert.equal(submitEditTransaction(plan, target).accepted, false);
  assert.deepEqual(shared.commits, []);
  assert.deepEqual(snapshot(shared.doc, shared.text), before);
});

test("the bound post-write phases ignore a host echo beside a local edit", () => {
  const previous = fixture();
  const shared = fixture();
  const start = EditorState.create({ doc: SOURCE });
  const echo = start.update({
    changes: { from: SOURCE.length, insert: "?" },
    annotations: loroSyncAnnotation.of("undo"),
  });
  const localEdit = { from: 4, to: 7, insert: "" };
  const local = echo.state.update({ changes: localEdit });

  // The echo has already reached Loro before the view reports this update.
  for (const current of [previous, shared]) {
    current.text.insert(SOURCE.length, "?");
    current.doc.commit({ origin: "host" });
    current.index.load(FILE);
  }
  legacyUpdate(previous, [echo, local]);

  const before = resolveFile(shared.doc, FILE);
  shared.text.delete(localEdit.from, localEdit.to - localEdit.from);
  shared.doc.commit();
  const batches = [{ edits: null }, {
    before: () => echo.state.doc.toString(),
    edits: [localEdit],
  }];
  const createdFragments = commitBoundTracking({
    doc: shared.doc, fileId: FILE, snapshot: before, readBatches: () => batches,
    tracked: true, me: AUTHOR, schedulePrune: () => {},
  });
  commitBoundAnchors({
    doc: shared.doc, fileId: FILE, anchors: shared.index, anchorMemory: shared.memory,
    batches, createdFragments,
  });
  assert.deepEqual(shared.commits, previous.commits);
  assert.equal(shared.text.toString(), "one  three?");
});

test("adjacent replacements match CodeMirror's tracked deletion and anchor", () => {
  const previous = fixture();
  const shared = fixture();
  const edits = [
    { from: 4, to: 5, insert: "A" },
    { from: 5, to: 7, insert: "B" },
  ];
  const start = EditorState.create({ doc: SOURCE });
  legacyUpdate(previous, [start.update({ changes: edits })]);

  const target = editTarget(shared, () => shared.doc.opCount());
  const live = target.readSnapshot();
  const plan = {
    file: live.file,
    baseRevision: live.revision,
    baseSource: live.source,
    source: "one AB three",
    changes: edits.map((edit) => ({ ...edit, expected: live.source.slice(edit.from, edit.to) })),
  };
  const result = submitEditTransaction(plan, target);
  assert.equal(result.accepted, true);
  assert.equal(result.snapshots[0].revision, shared.doc.opCount());
  assert.ok(result.snapshots[0].revision > plan.baseRevision);
  assert.deepEqual(shared.commits, previous.commits);
  const final = shared.commits.at(-1);
  assert.equal(final.source, "one AB three");
  assert.deepEqual(final.gaps.map(({ deleted }) => deleted), [["two"]]);
  assert.equal(final.anchors[0].detached, true);
  assert.equal(final.anchors[0].fragment.text, "two");
});
