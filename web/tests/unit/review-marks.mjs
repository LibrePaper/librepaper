// Review marks over the file on screen, in Source and in Visual, and when the
// tracked records are pruned. Driven with real EditorState and Loro documents,
// and a view whose marks are the state fields the editor really uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChangeSet, EditorState } from "@codemirror/state";
import { LoroDoc, LoroText } from "loro-crdt";
import { loadRunes } from "../helpers/runes.mjs";
import { changeMarks, changeMarksField } from "../../src/lib/change-marks.js";
import { commentMarksField } from "../../src/lib/source-comment-marks.js";
import { authorshipMarks } from "../../src/lib/authorship-marks.js";
import { CHANGES, PRUNE_ORIGIN, trackedSplice } from "../../src/lib/track-changes.js";

const { createReviewMarks } = await loadRunes(new URL("../../src/lib/review-marks.svelte.js", import.meta.url));

const ME = { who: "me", author: "Me" };
const PEER = "1";
const ADA = new Map([[PEER, { name: "Ada", accountId: null, agent: false, firstSeen: new Date(0) }]]);

function makeDoc(text) {
  const doc = new LoroDoc();
  doc.setPeerId(PEER);
  const body = doc.getMap("files").setContainer("f1", new LoroText());
  if (text) body.insert(0, text);
  doc.commit();
  return doc;
}

// A view: its state holds the real fields, and dispatch counts what it is sent.
function fakeView(text) {
  return {
    dispatches: 0,
    state: EditorState.create({ doc: text, extensions: [changeMarks(), commentMarksField, authorshipMarks()] }),
    dispatch(spec) {
      this.dispatches += 1;
      this.state = this.state.update(spec).state;
    },
  };
}

function setup({ text = "hello world", doc = makeDoc(text), authorship = null } = {}) {
  const live = { view: fakeView(text), doc, file: "f1", me: ME, selected: null, authorship, summaries: [] };
  const marks = createReviewMarks({
    get view() { return live.view; },
    get doc() { return live.doc; },
    get file() { return live.file; },
    get me() { return live.me; },
    get selected() { return live.selected; },
    get authorship() { return live.authorship; },
    textOf: (id) => live.doc.getMap("files").get(id),
    onauthorship: (summary) => live.summaries.push(summary),
  });
  return { live, marks };
}

const comment = (id, file, from, to) => ({ id, file, from, to, highlight: false, color: null, selected: false });
const spans = (list) => list.map(({ id, from, to }) => [id, from, to]);

function drawnComments(state) {
  const out = [];
  state.field(commentMarksField).between(0, state.doc.length, (from, to, decoration) => {
    out.push([decoration.spec.attributes["data-comment-id"], from, to]);
  });
  return out;
}

test("only the comments of the file on screen are drawn in Source and published to Visual", () => {
  const { live, marks } = setup();
  marks.setComments([comment("c1", "f1", 0, 5), comment("c2", "other", 6, 11)]);
  assert.deepEqual(drawnComments(live.view.state), [["c1", 0, 5]]);
  assert.deepEqual(spans(marks.comments), [["c1", 0, 5]]);
});

test("comments follow an edit in Source and a Visual change set, and a deleted one is dropped", () => {
  const { live, marks } = setup();
  marks.setComments([comment("c1", "f1", 0, 5), comment("c2", "f1", 6, 11), comment("c3", "other", 0, 2)]);

  // An insertion inside c1 widens it, and moves c2 along with the text after it.
  live.view.dispatch({ changes: { from: 3, insert: "XX" } });
  marks.mapFromSource(live.view.state, "f1");
  assert.deepEqual(spans(marks.comments), [["c1", 0, 7], ["c2", 8, 13]]);

  // A Visual change that deletes c2's text drops c2. c1 keeps its place.
  marks.mapFromVisual("f1", ChangeSet.of([{ from: 8, to: 13 }], 13));
  assert.deepEqual(spans(marks.comments), [["c1", 0, 7]]);

  // Another file's comment was never touched by either edit.
  live.file = "other";
  marks.draw();
  assert.deepEqual(spans(marks.comments), [["c3", 0, 2]]);
});

test("changes with none to draw dispatch nothing, but clear marks left from before", () => {
  const doc = makeDoc("hello world");
  const { live, marks } = setup({ doc });
  marks.drawChanges();
  assert.equal(live.view.dispatches, 0);

  trackedSplice(doc, "f1", 0, 5, "HI", ME);
  doc.commit();
  marks.drawChanges();
  assert.equal(live.view.dispatches, 1);
  assert.ok(live.view.state.field(changeMarksField).size > 0);

  doc.getMap(CHANGES).clear();
  doc.commit();
  marks.drawChanges();
  assert.equal(live.view.dispatches, 2);
  assert.equal(live.view.state.field(changeMarksField).size, 0);
});

test("several changes in one tick make one redraw of the changes", async () => {
  const doc = makeDoc("hello world");
  trackedSplice(doc, "f1", 0, 5, "HI", ME);
  doc.commit();
  const { live, marks } = setup({ doc });
  marks.drawChanges();
  const before = live.view.dispatches;
  marks.changed();
  marks.changed();
  marks.changed();
  await Promise.resolve();
  assert.equal(live.view.dispatches - before, 1);
});

test("authorship waits 400 ms after the last change", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { live, marks } = setup({ doc: makeDoc("hello"), authorship: { authors: ADA, only: null } });
  marks.changed();
  t.mock.timers.tick(300);
  marks.changed();
  t.mock.timers.tick(399);
  assert.equal(live.summaries.length, 0);
  t.mock.timers.tick(1);
  assert.equal(live.summaries.length, 1);
  assert.equal(live.summaries[0].rows[0].chars, 5);
});

test("authorship does nothing while it is off, and publishes null when turned off", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { live, marks } = setup({ doc: makeDoc("hello") });
  marks.changed();
  t.mock.timers.tick(1000);
  assert.deepEqual(live.summaries, []);
  marks.drawAuthorship();
  assert.deepEqual(live.summaries, [null]);
});

// A document with one tracked change, so that a prune has records to tidy, and
// a record of each commit that prune makes.
function pruning(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const doc = makeDoc("hello");
  trackedSplice(doc, "f1", 0, 1, "J", ME);
  doc.commit();
  const pruned = [];
  const commit = doc.commit.bind(doc);
  doc.commit = (options) => {
    if (options?.origin === PRUNE_ORIGIN) pruned.push(Date.now());
    return commit(options);
  };
  return { ...setup({ doc }), pruned };
}

test("prune runs 4 s after the last edit", (t) => {
  const { marks, pruned } = pruning(t);
  marks.schedulePrune();
  t.mock.timers.tick(3000);
  marks.schedulePrune();
  t.mock.timers.tick(3999);
  assert.deepEqual(pruned, []);
  t.mock.timers.tick(1);
  t.mock.timers.tick(10);
  assert.equal(pruned.length, 1);
});

test("prune runs at most 30 s after a continuous run of edits began", (t) => {
  const { marks, pruned } = pruning(t);
  for (let at = 0; at < 29000; at += 1000) {
    marks.schedulePrune();
    t.mock.timers.tick(1000);
  }
  marks.schedulePrune();
  t.mock.timers.tick(999);
  assert.deepEqual(pruned, []);
  t.mock.timers.tick(10);
  assert.equal(pruned.length, 1);
});

test("stop cancels the pending authorship redraw and prune", (t) => {
  const { live, marks, pruned } = pruning(t);
  live.authorship = { authors: ADA, only: null };
  marks.changed();
  marks.schedulePrune();
  marks.stop();
  t.mock.timers.tick(60000);
  assert.deepEqual(live.summaries, []);
  assert.deepEqual(pruned, []);
});
