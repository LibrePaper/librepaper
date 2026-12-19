import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc } from "loro-crdt";
import { durableProjectPersistence } from "../../src/lib/offline-persistence.js";
import { projectIdentity } from "../../src/lib/project-identity.js";
import { createProjectSession } from "../../src/lib/project-session.js";

function request(value) {
  const pending = { result: value };
  queueMicrotask(() => pending.onsuccess());
  return pending;
}

function quotaLimitedPersistence(seed) {
  const state = {
    version: 3,
    snapshot: seed.export({ mode: "snapshot" }),
    vector: seed.oplogVersion().encode(),
  };
  const updates = [];
  const quotaError = new DOMException("Storage quota exceeded", "QuotaExceededError");
  let full = true;
  const database = {
    close() {},
    transaction(store, mode) {
      const transaction = {
        objectStore() {
          if (store === "states") return { get: () => request(state) };
          assert.equal(store, "updates");
          return {
            index: () => ({
              getAll: () => request(updates.slice()),
              count: () => request(updates.length),
            }),
            add(row) {
              assert.equal(mode, "readwrite");
              setImmediate(() => {
                if (full) {
                  transaction.error = quotaError;
                  transaction.onabort();
                } else {
                  updates.push(row);
                  transaction.oncomplete();
                }
              });
            },
          };
        },
      };
      return transaction;
    },
  };
  const persistence = durableProjectPersistence(
    projectIdentity({ server: "https://example.test", documentId: "11111111-1111-4111-8111-111111111111" }),
    { open: () => request(database) },
  );
  return {
    persistence,
    quotaError,
    updates,
    freeSpace() { full = false; },
  };
}

test("a quota-aborted offline write remains unsaved until a successful retry", async () => {
  const seed = new LoroDoc();
  seed.getText("t").insert(0, "saved");
  seed.commit();
  const { persistence, quotaError, freeSpace } = quotaLimitedPersistence(seed);
  const doc = new LoroDoc();
  const reports = [];
  const writer = persistence.open(doc, {
    hydrated() {},
    writing() { reports.push("writing"); },
    failed(error) { reports.push(error); },
    persisted() { reports.push("saved"); },
  });
  const readLocalText = async () => {
    const reopened = new LoroDoc();
    const reader = persistence.open(reopened, {
      hydrated() {},
      failed(error) { assert.fail(error); },
    });
    try {
      await reader.hydration;
      return reopened.getText("t").toString();
    } finally {
      reader.close();
    }
  };

  try {
    await writer.hydration;
    assert.equal(doc.getText("t").toString(), "saved");
    doc.getText("t").insert(5, " plus edit");
    doc.commit();
    await assert.rejects(writer.flush(), { name: "QuotaExceededError" });
    assert.equal(reports[0], "writing");
    assert.equal(reports.at(-1), quotaError);
    assert.ok(!reports.includes("saved"));
    assert.equal(await readLocalText(), "saved");
    assert.equal(doc.getText("t").toString(), "saved plus edit");

    freeSpace();
    await writer.flush();
    assert.equal(reports.at(-1), "saved");
    assert.equal(await readLocalText(), "saved plus edit");
  } finally {
    writer.close();
  }
});

test("a session recovers a quota-aborted edit locally while it still awaits server durability", async () => {
  const seed = new LoroDoc();
  seed.getText("t").insert(0, "saved");
  seed.commit();
  const { persistence, quotaError, updates, freeSpace } = quotaLimitedPersistence(seed);
  const vector = btoa(String.fromCharCode(...seed.oplogVersion().encode()));
  const join = { protocol: "librepaper.room.v3", vector, durableVector: vector };
  const states = [];
  const sent = [];
  const session = createProjectSession({
    persistence,
    send: (message) => sent.push(message),
    onState: (state) => states.push(state),
    presenceId: () => "quota-writer",
  });

  let reopened;
  try {
    await session.start(join);
    sent.length = 0;
    assert.equal(states.at(-1).pending, 0);
    assert.equal(states.at(-1).local, true);

    const text = session.doc.getText("t");
    text.insert(5, " plus edit");
    session.doc.commit();
    assert.equal(sent.filter(message => message.type === "doc-update").length, 1);
    const edit = sent.at(-1);
    assert.equal(edit.type, "doc-update");
    session.acknowledge(edit.seq);
    assert.equal(states.at(-1).pending, 1);

    await assert.rejects(session.persist(), { name: "QuotaExceededError" });
    assert.equal(states.at(-1).localError, quotaError.message);
    assert.equal(states.at(-1).local, false);
    assert.equal(states.at(-1).pending, 1);
    assert.equal(text.toString(), "saved plus edit");
    assert.equal(updates.length, 0);

    freeSpace();
    await session.persist();
    assert.equal(states.at(-1).local, true);
    assert.equal(states.at(-1).localError, "");
    assert.equal(states.at(-1).localPending, 0);
    assert.equal(states.at(-1).pending, 1);
    assert.equal(updates.length, 1);

    const restoredStates = [];
    reopened = createProjectSession({
      persistence,
      send() {},
      onState: (state) => restoredStates.push(state),
      presenceId: () => "quota-reopened",
    });
    await reopened.start(join);
    assert.equal(reopened.doc.getText("t").toString(), "saved plus edit");
    assert.equal(reopened.doc.oplogVersion().compare(session.doc.oplogVersion()), 0);
    assert.equal(restoredStates.at(-1).pending, 1);

    const savedEdit = btoa(String.fromCharCode(...session.doc.oplogVersion().encode()));
    reopened.durable(savedEdit);
    assert.equal(restoredStates.at(-1).pending, 0);
  } finally {
    reopened?.leave();
    session.leave();
  }
});
