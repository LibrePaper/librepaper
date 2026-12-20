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
    const result = edits.transactBatch([plan], {});
    assert.equal(result.accepted, true);
    assert.equal(result.snapshots[0].source, "new");
    assert.ok(result.snapshots[0].revision > base.revision);
  } finally {
    session.destroy();
  }
});

test("a session transaction reads Loro text once for validation and once for acknowledgment", t => {
  const { doc, session } = fixture();
  const edits = session.forTarget(() => ({ path: "main.md", revision: doc.opCount() }));
  try {
    const base = edits.readSnapshot("file");
    const plan = planSourceEdits(base, [{ from: 0, to: 3, expected: "old", insert: "new" }]);
    const read = t.mock.method(LoroText.prototype, "toString");
    const result = edits.transact(plan, {});
    assert.equal(result.accepted, true);
    assert.equal(result.snapshots[0].source, "new");
    assert.equal(read.mock.callCount(), 2);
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
    assert.equal(session.textRevision(text.id), 2);
    session.destroy();
    session.observeChanges(() => assert.fail("disposed session reported a change"));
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
    assert.equal(session.textRevision(text.id), 2);
  } finally {
    session.destroy();
  }
});

test("a browser session tracks edits between view observers without calling the detached view", () => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "old");
  doc.commit();
  const session = createDocumentSession(doc);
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

test("offscreen edits preserve the binding, review commit and anchor origin", () => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "abcdef");
  createAnchor(doc, "file", "comment", 2, 4, { exact: "cd", prefix: "ab", suffix: "ef" });
  doc.getMap("paths").set("file", "main.md");
  doc.commit();
  const anchors = new AnchorIndex(doc);
  const session = createDocumentSession(doc, {
    anchors, anchorMemory: new MoveMemory(),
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

    const result = session.prepareOffscreen("file", text.id, edits, review)();
    assert.equal(result.accepted, true);
    assert.equal(result.committed, true);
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

test("an offscreen edit reports its write when acknowledgment loses the file path", () => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "before");
  doc.commit();
  const session = createDocumentSession(doc, { anchors: new AnchorIndex(doc), anchorMemory: new MoveMemory() });
  let path = "paper.md";
  const unsubscribe = doc.subscribe(batch => {
    if (batch.events.some(event => event.target === text.id)) path = "";
  });
  try {
    const write = session.prepareOffscreen("file", text.id, [{ from: 0, to: 6, insert: "after" }], {
      tracked: false, me: { who: "user", author: "User" }, readPath: () => path,
    });
    assert.deepEqual(write(), { accepted: false, committed: true, reason: "result-mismatch" });
    assert.equal(text.toString(), "after");
  } finally {
    unsubscribe();
    session.destroy();
  }
});

test("a native Source batch commits both texts before anchors and undoes them together", () => {
  const doc = new LoroDoc();
  const main = doc.getMap("files").setContainer("main", new LoroText());
  const notes = doc.getMap("files").setContainer("notes", new LoroText());
  main.insert(0, "abcdef");
  notes.insert(0, "notes");
  createAnchor(doc, "main", "comment", 2, 4, { exact: "cd", prefix: "ab", suffix: "ef" });
  doc.commit();
  const anchors = new AnchorIndex(doc);
  const session = createDocumentSession(doc, { anchors, anchorMemory: new MoveMemory() });
  const source = session.forSource("main", main.id);
  source.loadAnchors();
  const readTexts = () => [main.toString(), notes.toString()];
  const observedAnchors = [];
  const unsubscribe = doc.subscribe(({ origin }) => {
    if (origin === ANCHORS_ORIGIN) observedAnchors.push(readTexts());
  });
  const edits = [{ from: 2, to: 4, insert: "" }];
  const review = { tracked: true, me: { who: "user", author: "User" } };
  try {
    const writeNotes = session.prepareOffscreen("notes", notes.id, [{ from: 5, to: 5, insert: "!" }], {
      ...review, readPath: () => "notes.md",
    });
    assert.ok(writeNotes);
    const result = session.runSourceBatch(() => {
      const finish = source.begin();
      assert.ok(finish);
      source.write([edits]);
      finish(() => [{ edits, before: () => "abcdef" }], () => review, () => {}, () => {
        assert.equal(main.toString(), "abef");
        assert.ok(listChanges(doc).length, "review is committed before the local edit callback");
      });
      assert.deepEqual(observedAnchors, []);
      assert.equal(writeNotes().accepted, true);
      return "written";
    });
    assert.equal(result, "written");
    assert.deepEqual(readTexts(), ["abef", "notes!"]);
    assert.deepEqual(observedAnchors, [["abef", "notes!"]]);
    assert.equal(session.history.undo(), true);
    assert.deepEqual(readTexts(), ["abcdef", "notes"]);
    assert.deepEqual(listChanges(doc), []);
  } finally {
    unsubscribe();
    session.destroy();
  }
});

test("a failed Source batch drains anchor work and releases its deferred queue", t => {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("file", new LoroText());
  text.insert(0, "abcdef");
  createAnchor(doc, "file", "comment", 2, 4, { exact: "cd", prefix: "ab", suffix: "ef" });
  doc.commit();
  const anchors = new AnchorIndex(doc);
  const session = createDocumentSession(doc, { anchors, anchorMemory: new MoveMemory() });
  const source = session.forSource("file", text.id);
  source.loadAnchors();
  const record = t.mock.method(anchors, "record");
  function remove(from, to) {
    const edits = [{ from, to, insert: "" }];
    const before = text.toString();
    const finish = source.begin();
    assert.ok(finish);
    source.write([edits]);
    finish(() => [{ edits, before: () => before }], () => ({ tracked: false }), () => {}, () => {});
  }
  try {
    const failure = new Error("Source command interrupted after a write");
    assert.throws(() => session.runSourceBatch(() => {
      remove(2, 3);
      assert.equal(record.mock.callCount(), 0);
      throw failure;
    }), error => error === failure);
    assert.equal(record.mock.callCount(), 1);
    assert.equal(text.toString(), "abdef");

    remove(2, 3);
    assert.equal(record.mock.callCount(), 2, "later edits follow anchors without a batch");
    assert.equal(text.toString(), "abef");
  } finally {
    session.destroy();
  }
});

test("Source refuses a retired container before the write and during finish", () => {
  const { doc, text, session } = fixture();
  const source = session.forSource("file", text.id);
  try {
    const finish = source.begin();
    assert.ok(finish);
    const replacement = doc.getMap("files").setContainer("file", new LoroText());
    replacement.insert(0, "old");
    doc.commit();
    assert.equal(source.isBound(), false);
    assert.equal(source.begin(), null);
    source.write([[{ from: 0, to: 3, insert: "new" }]]);
    const unexpected = () => assert.fail("retired Source binding continued its write phases");
    finish(unexpected, unexpected, unexpected, unexpected);
    assert.equal(replacement.toString(), "old");
    assert.deepEqual(listChanges(doc), []);
  } finally {
    session.destroy();
  }
});
