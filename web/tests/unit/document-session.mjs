import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText } from "loro-crdt";
import { AnchorIndex, ANCHORS_ORIGIN, createAnchor, MoveMemory } from "../../src/lib/anchors.js";
import { listChanges } from "../../src/lib/track-changes.js";
import { createDocumentSession } from "../../src/lib/document-session.js";
import { planSourceEdits } from "../../src/lib/edit-transactions.js";

function fixture() {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "old");
  doc.commit();
  const session = createDocumentSession(doc, { history: { mergeInterval: 0 } });
  return { doc, text, session };
}

test("a guarded target rereads the location and source for submission", () => {
  const { doc, text, session } = fixture();
  let path = "main.md";
  let expectedSource;
  const edits = session.forTarget(() => ({ path, revision: doc.opCount(), source: expectedSource }));
  try {
    const base = edits.readSnapshot("file");
    const plan = planSourceEdits(base, [{ from: 0, to: 3, expected: "old", insert: "new" }]);
    path = "renamed.md";
    assert.equal(edits.transact(plan, {}).accepted, false);
    assert.equal(text.toString(), "old");

    path = "main.md";
    expectedSource = "previous";
    assert.equal(edits.readSnapshot("file"), null);
    assert.equal(edits.transact(plan, {}).accepted, false);
    assert.equal(text.toString(), "old");

    expectedSource = undefined;
    const result = edits.transact(plan, {});
    assert.equal(result.accepted, true);
    assert.equal(result.snapshots[0].source, "new");
    assert.ok(result.snapshots[0].revision > base.revision);
  } finally {
    session.destroy();
  }
});

test("an RPC uses session history and the target goes stale on teardown", () => {
  const { doc, text, session } = fixture();
  const edits = session.forTarget(() => ({ path: "main.md", revision: doc.opCount(), containerId: text.id }));
  try {
    const plan = planSourceEdits(edits.readSnapshot("file"), [{ from: 3, to: 3, expected: "", insert: "!" }]);
    assert.equal(edits.transactRpc(plan, {}).accepted, true);
    assert.equal(session.history.undo(), true);
    assert.equal(text.toString(), "old");
    session.destroy();
    assert.equal(edits.readSnapshot("file"), null);
    assert.equal(edits.transactRpc(plan, {}).accepted, false);
  } finally {
    session.destroy();
  }
});

test("observed text revisions track separate containers before notifying the adapter", () => {
  const { doc, text, session } = fixture();
  const other = doc.getMap("files").setContainer("other", new LoroText());
  doc.commit();
  const observed = [];
  const stop = session.observeChanges(() => {
    observed.push([session.textRevision(text.id), session.textRevision(other.id)]);
  });
  try {
    text.insert(0, "!");
    doc.commit();
    other.insert(0, "?");
    doc.commit();
    assert.deepEqual(observed, [[1, 0], [1, 1]]);
    stop();
    text.insert(0, "!");
    doc.commit();
    assert.equal(session.textRevision(text.id), 1);
    session.observeChanges(() => assert.fail("disposed session reported a change"));
    session.destroy();
    other.insert(0, "?");
    doc.commit();
    assert.equal(session.textRevision(other.id), 0);
    assert.deepEqual(observed, [[1, 0], [1, 1]]);
  } finally {
    session.destroy();
  }
});

test("replacing a document observer retires its callback and stop handle", () => {
  const { doc, text, session } = fixture();
  const calls = [];
  const stopFirst = session.observeChanges(() => calls.push("first"));
  const stopSecond = session.observeChanges(() => calls.push("second"));
  try {
    stopFirst();
    text.insert(3, "!");
    doc.commit();
    assert.deepEqual(calls, ["second"]);
    assert.equal(session.textRevision(text.id), 1);
    stopSecond();
    text.insert(4, "?");
    doc.commit();
    assert.deepEqual(calls, ["second"]);
    assert.equal(session.textRevision(text.id), 1);
  } finally {
    session.destroy();
  }
});

test("a browser session tracks edits between view observers without calling the detached view", () => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "old");
  doc.commit();
  const session = createDocumentSession(doc, { keepRevisions: true });
  const changes = [];
  const stopFirst = session.observeChanges(() => changes.push("first"));
  try {
    stopFirst();
    text.insert(3, "!");
    doc.commit();
    assert.deepEqual(changes, []);
    assert.equal(session.textRevision(text.id), 1);

    session.observeChanges(() => changes.push("second"));
    assert.equal(session.history.undo(), true);
    assert.equal(text.toString(), "old");
    assert.equal(session.textRevision(text.id), 2);
    assert.deepEqual(changes, ["second"]);
  } finally {
    session.destroy();
  }
});

test("a target uses the current binding's revision and rejects a replaced binding", () => {
  const { doc, text, session } = fixture();
  const edits = session.forTarget(() => ({ path: "main.md" }));
  session.observeChanges(() => {});
  try {
    text.insert(3, "!");
    doc.commit();
    const base = edits.readSnapshot("file");
    assert.equal(base.revision, 1);
    assert.equal(base.file.containerId, session.textOf("file").id);
    const plan = planSourceEdits(base, [{ from: 3, to: 4, expected: "!", insert: "?" }]);

    const replacement = doc.getMap("files").setContainer("file", new LoroText());
    doc.commit();
    replacement.insert(0, base.source);
    doc.commit();
    const live = edits.readSnapshot("file");
    assert.equal(live.revision, base.revision);
    assert.equal(live.source, base.source);
    assert.notEqual(live.file.containerId, base.file.containerId);
    assert.equal(edits.transact(plan, {}).accepted, false);
    assert.equal(replacement.toString(), base.source);
  } finally {
    session.destroy();
  }
});

test("implicit revisions require an active observer", () => {
  const { doc, text, session } = fixture();
  const implicit = session.forTarget(() => ({ path: "main.md" }));
  const explicit = session.forTarget(() => ({ path: "main.md", revision: doc.opCount() }));
  const replace = snapshot => planSourceEdits(snapshot, [{ from: 0, to: 1, expected: "o", insert: "O" }]);
  try {
    assert.equal(implicit.readSnapshot("file"), null);
    assert.equal(implicit.transact(replace(explicit.readSnapshot("file")), {}).accepted, false);
    assert.equal(text.toString(), "old");

    const stop = session.observeChanges(() => {});
    assert.equal(implicit.transact(replace(implicit.readSnapshot("file")), {}).accepted, true);
    const current = implicit.readSnapshot("file");
    const plan = planSourceEdits(current, [{ from: 0, to: 1, expected: "O", insert: "o" }]);
    stop();
    assert.equal(implicit.readSnapshot("file"), null);
    assert.equal(implicit.transact(plan, {}).accepted, false);
    assert.equal(explicit.readSnapshot("file").source, "Old");
  } finally {
    session.destroy();
  }
});

test("offscreen edits preserve the binding, review commit and anchor origin", () => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "abcdef");
  createAnchor(doc, "file", "comment", 2, 4, { exact: "cd", prefix: "ab", suffix: "ef" });
  doc.getMap("paths").set("file", "main.md");
  doc.commit();
  const anchors = new AnchorIndex(doc);
  const session = createDocumentSession(doc, {
    anchors, anchorMemory: new MoveMemory(), keepRevisions: true,
  });
  const batches = [];
  const unsubscribe = doc.subscribe(batch => batches.push(batch));
  const review = {
    tracked: true, me: { who: "user", author: "User" },
    readPath: () => doc.getMap("paths").get("file"),
  };
  const edits = [{ from: 2, to: 4, insert: "" }, { from: 0, to: 1, insert: "X\r\n" }];
  try {
    assert.equal(session.prepareOffscreen("file", "old-binding", edits, review), null);
    assert.equal(session.prepareOffscreen("file", text.id, edits, { ...review, readPath: () => "" }), null);
    assert.equal(text.toString(), "abcdef");
    assert.equal(batches.length, 0);

    assert.equal(session.prepareOffscreen("file", text.id, edits, review)(), true);
    assert.equal(text.toString(), "X\nbef");
    assert.equal(session.textRevision(text.id), 1);
    assert.ok(listChanges(doc).length);
    assert.equal(batches.length, 2);
    assert.notEqual(batches[0].origin, ANCHORS_ORIGIN);
    assert.equal(batches[1].origin, ANCHORS_ORIGIN);
    assert.equal(session.history.undo(), true);
    assert.equal(text.toString(), "abcdef");
    assert.deepEqual(listChanges(doc), []);
  } finally {
    unsubscribe();
    session.destroy();
  }
});
