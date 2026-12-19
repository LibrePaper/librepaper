import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText } from "loro-crdt";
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
  const edits = session.forTarget(() => ({ path, revision: doc.opCount() }));
  try {
    const base = edits.readSnapshot("file");
    const plan = planSourceEdits(base, [{ from: 0, to: 3, expected: "old", insert: "new" }]);
    path = "renamed.md";
    assert.equal(edits.transact(plan, {}).accepted, false);
    assert.equal(text.toString(), "old");

    path = "main.md";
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
