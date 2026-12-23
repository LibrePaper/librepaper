import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, VersionVector } from "loro-crdt";
import { durableProjectPersistence } from "../../src/lib/offline-persistence.js";
import { projectIdentity, projectIdentityKey } from "../../src/lib/project-identity.js";
import { createProjectSession } from "../../src/lib/project-session.js";

function request(value, gate = null) {
  const pending = { result: value };
  if (gate) gate.then(() => pending.onsuccess());
  else queueMicrotask(() => pending.onsuccess());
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
      writing() { assert.fail("Reopening saved text must not schedule another write"); },
      persisted() { assert.fail("Reopening saved text must not rewrite the cache"); },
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

test("a quota-aborted edit with a lost acknowledgement recovers and replays without duplication", async () => {
  const seed = new LoroDoc();
  seed.getText("t").insert(0, "saved");
  seed.commit();
  const { persistence, freeSpace, updates } = quotaLimitedPersistence(seed);
  const vector = btoa(String.fromCharCode(...seed.oplogVersion().encode()));
  const join = { protocol: "librepaper.room.v3", vector, durableVector: vector };
  const sent = [];
  const session = createProjectSession({ persistence, send: message => sent.push(message), onState() {}, presenceId: () => "lost-ack" });
  const server = seed.fork();
  const apply = message => server.import(Uint8Array.from(atob(message.update), character => character.charCodeAt(0)));
  let reopened;
  try {
    await session.start(join);
    sent.length = 0;
    session.doc.getText("t").insert(5, " once");
    session.doc.commit();
    const edit = sent.find(message => message.type === "doc-update");
    assert.ok(edit);
    apply(edit); // The server accepted the bytes, but its acknowledgement was lost.
    await assert.rejects(session.persist(), { name: "QuotaExceededError" });
    assert.equal(updates.length, 0);
    assert.equal(session.doc.getText("t").toString(), "saved once");

    freeSpace();
    await session.persist();
    await session.persist();
    assert.equal(updates.length, 1, "retry journals the original edit exactly once");
    session.leave();

    const replay = [];
    const states = [];
    reopened = createProjectSession({ persistence, send: message => replay.push(message), onState: state => states.push(state), presenceId: () => "lost-ack-reopened" });
    await reopened.start(join);
    assert.equal(reopened.doc.getText("t").toString(), "saved once");
    assert.equal(reopened.doc.oplogVersion().compare(server.oplogVersion()), 0);
    const catchup = replay.filter(message => message.type === "doc-update");
    assert.ok(catchup.length > 0);
    for (const message of catchup) apply(message);
    assert.equal(server.getText("t").toString(), "saved once", "replaying accepted bytes does not duplicate text");
    reopened.durable(btoa(String.fromCharCode(...server.oplogVersion().encode())));
    assert.equal(states.at(-1).pending, 0);
    await reopened.persist();
    assert.equal(updates.length, 1, "server confirmation adds no duplicate local row");
  } finally {
    reopened?.leave();
    session.leave();
  }
});

const identity = projectIdentity({
  server: "https://example.test",
  documentId: "22222222-2222-4222-8222-222222222222",
});

// `lock`, when given, holds back every read until it resolves, as a page frozen
// mid-write does to the real database.
function storedCopy(snapshot, initialUpdates = [], legacyIdentity = null, { deferUntilJoin = false, suggester, lock = null } = {}) {
  const key = projectIdentityKey(identity);
  const legacyKey = legacyIdentity && projectIdentityKey(legacyIdentity);
  const states = new Map([[legacyKey || key, snapshot]]);
  const suggesterKey = suggester && projectIdentityKey(suggester.identity);
  if (suggester) states.set(suggesterKey, suggester.state);
  let rows = initialUpdates;
  let nextWrite;
  let nextReadError;
  const database = {
    close() {},
    transaction(stores, mode) {
      const changes = [];
      const transaction = {
        objectStore(store) {
          assert.ok([stores].flat().includes(store));
          if (store === "states") return {
            get: (key) => request(states.get(key), lock),
            put: (value, key) => changes.push(() => states.set(key, value)),
            delete: (key) => changes.push(() => states.delete(key)),
          };
          assert.equal(store, "updates");
          return {
            index: (name) => {
              assert.equal(name, "project");
              return {
                getAll(project) {
                  assert.ok(project === key || project === legacyKey || project === suggesterKey);
                  if (!nextReadError) {
                    return request(rows.filter((row) => (row.project || key) === project), lock);
                  }
                  const pending = { error: nextReadError };
                  nextReadError = undefined;
                  queueMicrotask(() => pending.onerror());
                  return pending;
                },
                count(project) {
                  assert.equal(project, key);
                  return request(rows.length);
                },
              };
            },
            add(row) {
              assert.equal(row.project, key);
              changes.push(() => { rows = [...rows, row]; });
            },
            delete([project, id]) {
              assert.ok(project === key || project === legacyKey);
              changes.push(() => {
                rows = rows.filter((row) => (row.project || key) !== project || row.id !== id);
              });
            },
          };
        },
      };
      if (mode === "readwrite") {
        const finish = nextWrite;
        nextWrite = undefined;
        setImmediate(() => {
          const error = finish?.();
          if (error) {
            transaction.error = error;
            transaction.onabort();
            return;
          }
          for (const change of changes) change();
          transaction.oncomplete();
        });
      }
      return transaction;
    },
  };
  return {
    persistence: durableProjectPersistence(identity, { open: () => request(database) }, legacyIdentity, suggester?.identity, deferUntilJoin),
    appendFromOtherTab(row) { rows = [...rows, row]; },
    get suggesterState() { return states.get(suggesterKey); },
    get state() { return states.get(key); },
    get legacyState() { return states.get(legacyKey); },
    get rows() { return rows; },
    abortNextWrite(error) { nextWrite = () => error; },
    failNextUpdateRead(error) { nextReadError = error; },
  };
}

function append(doc, value) {
  const text = doc.getText("t");
  text.insert(text.length, value);
  doc.commit();
}

function snapshotRecord(doc) {
  return {
    version: 3,
    snapshot: doc.export({ mode: "snapshot" }),
    vector: doc.oplogVersion().encode(),
  };
}

function openCopy(persistence, failures = [], persisted = () => {}) {
  const doc = new LoroDoc();
  const handle = persistence.open(doc, {
    hydrated() {},
    writing() {},
    persisted,
    failed(error) { failures.push(error); },
  });
  return { doc, handle, failures };
}

async function assertReopened(persistence, expected) {
  const { doc, handle, failures } = openCopy(persistence);
  try {
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(doc.getText("t").toString(), expected.getText("t").toString());
    assert.equal(doc.oplogVersion().compare(expected.oplogVersion()), 0);
  } finally {
    handle.close();
  }
}

test("a failed first snapshot write is reported and the next save restores both edits", async () => {
  const store = storedCopy(undefined);
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    append(doc, "first offline edit");
    const error = new DOMException("Aborted", "AbortError");
    store.abortNextWrite(error);
    await assert.rejects(handle.flush(), { name: "AbortError" });
    assert.deepEqual(failures, [error]);
    assert.equal(store.state, undefined);
    assert.deepEqual(store.rows, []);

    append(doc, " and another");
    await handle.flush();
    assert.equal(store.state.version, 3);
    assert.deepEqual(store.rows, []);
    await assertReopened(store.persistence, doc);

    await handle.discard();
    assert.equal(store.state, undefined);
    assert.deepEqual(store.rows, []);
    await assertReopened(store.persistence, new LoroDoc());
  } finally {
    handle.close();
  }
});

test("failed hydration preserves the offline copy across a terminal short join and flush", async () => {
  const seed = new LoroDoc();
  append(seed, "snapshot");
  const record = snapshotRecord(seed);
  const from = seed.oplogVersion();
  append(seed, " and uninspected edits");
  const rows = [{ id: "first", update: seed.export({ mode: "update", from }) }];
  const store = storedCopy(record, rows);
  const error = new DOMException("Could not read the delta log", "UnknownError");
  store.failNextUpdateRead(error);
  const unjoinable = [];
  let discards = 0;
  let handle;
  const session = createProjectSession({
    send() {},
    onState() {},
    onUnjoinable: (info) => unjoinable.push(info),
    presenceId: () => "failed-hydration",
    persistence: {
      open(doc, events) {
        handle = store.persistence.open(doc, events);
        return { ...handle, discard: () => { discards += 1; return handle.discard(); } };
      },
    },
  });
  try {
    const vector = btoa(String.fromCharCode(...seed.oplogVersion().encode()));
    await session.rows({ protocol: "librepaper.room.v3", vector, updates: [] });
    assert.equal(handle.hydrationFacts().failed, true);
    assert.equal(session.doc.oplogVersion().toJSON().size, 0);
    assert.deepEqual(unjoinable, [{ empty: false }]);
    assert.equal(discards, 0);

    append(session.doc, "an edit on the failed handle");
    await assert.rejects(session.persist(), (failure) => failure === error);
    assert.equal(store.state, record);
    assert.equal(store.rows, rows);
    await assertReopened(store.persistence, seed);
  } finally {
    session.leave();
  }
});

test("hydration joins deltas stored out of causal order and appends from their combined vector", async () => {
  const seed = new LoroDoc();
  append(seed, "base");
  const record = snapshotRecord(seed);
  const base = seed.oplogVersion();
  append(seed, " first");
  const first = seed.export({ mode: "update", from: base });
  const midpoint = seed.oplogVersion();
  append(seed, " second");
  const second = seed.export({ mode: "update", from: midpoint });
  const store = storedCopy(record, [
    { id: "a", update: second },
    { id: "b", update: first },
  ]);
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(handle.hydrationFacts().rows, 2);
    assert.equal(doc.getText("t").toString(), "base first second");
    assert.equal(doc.oplogVersion().compare(seed.oplogVersion()), 0);
    append(doc, " third");
    await handle.flush();

    assert.deepEqual(store.rows.at(-1).update, doc.export({
      mode: "update",
      from: seed.oplogVersion(),
    }));
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});

test("flushing an unchanged multi-peer document adds no redundant delta rows", async () => {
  const seed = new LoroDoc();
  for (const peer of [1n, 2n, 3n, 4n]) {
    seed.setPeerId(peer);
    append(seed, String(peer));
  }
  const store = storedCopy(snapshotRecord(seed));
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(doc.oplogVersion().compare(seed.oplogVersion()), 0);
    await handle.flush();
    assert.equal(store.rows.length, 0);

    append(doc, " local edit");
    await handle.flush();
    assert.equal(store.rows.length, 1);
    await handle.flush();
    assert.equal(store.rows.length, 1);
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});

test("closing after a first read saves early commits without writing an empty document", async () => {
  for (const timing of ["empty", "before opening", "during hydration"]) {
    const store = storedCopy(undefined);
    const doc = new LoroDoc();
    const saved = Promise.withResolvers();
    let writes = 0;
    if (timing === "before opening") append(doc, timing);
    const handle = store.persistence.open(doc, {
      hydrated() {},
      writing() { writes++; },
      persisted: saved.resolve,
      failed: saved.reject,
    });
    try {
      if (timing === "during hydration") append(doc, timing);
      await handle.hydration;
      assert.equal(handle.hydrationFacts().found, false);
      assert.equal(writes, timing === "empty" ? 0 : 1, timing);
    } finally {
      handle.close();
    }
    if (timing === "empty") {
      assert.equal(writes, 0);
      assert.equal(store.state, undefined);
    } else {
      await saved.promise;
      await assertReopened(store.persistence, doc);
    }
  }
});

test("ordinary hydration saves edits committed while the disk read was in flight", async () => {
  const seed = new LoroDoc();
  append(seed, "on disk");
  const store = storedCopy(snapshotRecord(seed));
  const doc = new LoroDoc();
  const events = [];
  const handle = store.persistence.open(doc, {
    hydrated() { events.push("hydrated"); },
    writing() { events.push("writing"); },
    persisted() {},
    failed: assert.fail,
  });
  try {
    doc.getText("notes").insert(0, "before hydration");
    doc.commit();
    await handle.hydration;
    assert.deepEqual(events, ["hydrated", "writing"]);
    await handle.flush();
    const reopened = openCopy(store.persistence);
    try {
      await reopened.handle.hydration;
      assert.deepEqual(reopened.failures, []);
      assert.equal(reopened.doc.getText("t").toString(), "on disk");
      assert.equal(reopened.doc.getText("notes").toString(), "before hydration");
      assert.equal(reopened.doc.oplogVersion().compare(doc.oplogVersion()), 0);
    } finally {
      reopened.handle.close();
    }
  } finally {
    handle.close();
  }
});

test("saving a v2 cache folds embedded history into v3 without losing a concurrent row", async () => {
  for (const concurrent of [false, true]) {
    const previous = new LoroDoc();
    previous.setPeerId(1n);
    append(previous, "A");
    const snapshot = previous.export({ mode: "shallow-snapshot", frontiers: previous.oplogFrontiers() });
    const base = previous.oplogVersion();
    append(previous, "B");
    const record = {
      version: 2,
      snapshot,
      updates: [previous.export({ mode: "update", from: base })],
      vector: previous.oplogVersion().encode(),
    };
    const store = storedCopy(record);
    const { doc, handle } = openCopy(store.persistence);
    try {
      await handle.hydration;
      assert.equal(doc.getText("t").toString(), "AB");
      assert.equal(doc.oplogVersion().compare(previous.oplogVersion()), 0);

      const otherTab = new LoroDoc();
      otherTab.setPeerId(2n);
      if (concurrent) {
        otherTab.import(snapshot);
        otherTab.importBatch(record.updates);
        const before = otherTab.oplogVersion();
        otherTab.getText("notes").insert(0, "other tab");
        otherTab.commit();
        const update = otherTab.export({ mode: "update", from: before });
        store.appendFromOtherTab({ id: "other:1", update });
      }

      append(doc, "C");
      await handle.flush();
      assert.equal(store.state.version, 3);
      assert.equal(store.state.updates, undefined);
      assert.deepEqual(store.rows, []);
      const expected = doc.fork();
      if (concurrent) {
        expected.import(otherTab.export({ mode: "update", from: previous.oplogVersion() }));
      }
      const { doc: reopened, handle: recovery, failures } = openCopy(store.persistence);
      try {
        await recovery.hydration;
        assert.deepEqual(failures, []);
        assert.equal(reopened.getText("t").toString(), "ABC");
        assert.equal(reopened.getText("notes").toString(), concurrent ? "other tab" : "");
        assert.equal(reopened.oplogVersion().compare(expected.oplogVersion()), 0);
        assert.equal(VersionVector.decode(store.state.vector).compare(expected.oplogVersion()), 0);
      } finally {
        recovery.close();
      }
    } finally {
      handle.close();
    }
  }
});

test("v2 conversion retains embedded and concurrent bytes when a row needs missing history", async () => {
  const seed = new LoroDoc();
  append(seed, "A");
  const snapshot = seed.export({ mode: "snapshot" });
  const base = seed.oplogVersion();
  append(seed, "B");
  const record = { version: 2, snapshot, updates: [seed.export({ mode: "update", from: base })] };
  const store = storedCopy(record);
  const { doc, handle } = openCopy(store.persistence);
  try {
    await handle.hydration;
    const otherTab = seed.fork();
    append(otherTab, " missing");
    const missing = otherTab.oplogVersion();
    append(otherTab, " dependent");
    const unresolved = { id: "other:dependent", update: otherTab.export({ mode: "update", from: missing }) };
    store.appendFromOtherTab(unresolved);
    append(doc, "C");
    await handle.flush();
    assert.equal(store.state, record);
    assert.deepEqual(store.rows[0], unresolved);
    assert.equal(store.rows.length, 2, "the new tab's edit is also journaled");
    const repaired = seed.fork();
    repaired.import(store.rows[1].update);
    assert.equal(repaired.getText("t").toString(), "ABC");
  } finally {
    handle.close();
  }
});

test("deferred edits stay on disk until replay supplies their missing base", async () => {
  const remote = new LoroDoc();
  append(remote, "server base");
  const base = remote.export({ mode: "snapshot" });
  const baseVector = remote.oplogVersion();
  append(remote, " deferred");
  const deferred = remote.export({ mode: "update", from: baseVector });
  const record = { version: 3, snapshot: deferred };
  const store = storedCopy(record);
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(handle.hydrationFacts().discarded, true);
    assert.equal(handle.hydrationFacts().deferredPieces, 1);
    assert.equal(doc.getText("t").toString(), "");
    await handle.flush();
    assert.equal(store.state, record);
    assert.deepEqual(store.rows, []);

    append(doc, "independent ");
    await handle.flush();
    assert.equal(store.state, record);
    assert.equal(store.rows.length, 1);

    const deferredReader = openCopy(store.persistence);
    try {
      await deferredReader.handle.hydration;
      assert.deepEqual(deferredReader.failures, []);
      assert.deepEqual(deferredReader.handle.deferredScopes()[0].pieces, [deferred, store.rows[0].update]);
    } finally {
      deferredReader.handle.close();
    }

    doc.import(base);
    const [scope] = handle.deferredScopes();
    doc.importBatch(scope.pieces);
    scope.applied();
    assert.equal(handle.hydrationFacts().deferredPieces, 0);
    await handle.flush();
    assert.deepEqual(store.rows, []);
    assert.ok(doc.getText("t").toString().includes("server base deferred"));
    assert.ok(doc.getText("t").toString().includes("independent "));
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});

function rebasedCopies() {
  const server = new LoroDoc();
  server.setPeerId(1n);
  append(server, "original");
  const older = server.export({ mode: "shallow-snapshot", frontiers: server.oplogFrontiers() });
  const oldVector = server.oplogVersion();
  append(server, " previously saved");
  const pending = [{ id: "local:1", update: server.export({ mode: "update", from: oldVector }) }];
  append(server, " new root");
  const newer = server.export({ mode: "shallow-snapshot", frontiers: server.oplogFrontiers() });

  const secondary = new LoroDoc();
  secondary.setPeerId(2n);
  secondary.import(newer);
  append(secondary, " recovered suggestion");
  const suggester = { identity: { ...identity, access: "suggester" }, state: snapshotRecord(secondary) };
  return { older: { version: 3, snapshot: older }, pending, suggester, newer };
}

test("a rebase retry loads the fresh shallow base before replaying the disk scopes", async () => {
  const { older, newer, pending, suggester } = rebasedCopies();
  const store = storedCopy(older, pending, null, { deferUntilJoin: true, suggester });
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(doc.oplogVersion().length(), 0);
    assert.equal(handle.deferredScopes().length, 2);
    await handle.flush();
    await handle.discard();
    assert.equal(store.state, older, "a retry without a server base preserves the original snapshot");
    assert.deepEqual(store.rows, pending);

    doc.import(newer);
    assert.equal(doc.getText("t").toString(), "original previously saved new root");
    const previousBase = new LoroDoc();
    previousBase.import(older.snapshot);
    previousBase.importBatch(pending.map(row => row.update));
    assert.equal(doc.shallowSinceVV().compare(previousBase.oplogVersion()), 1, "the new root exceeds the entire old copy");
    await handle.flush();
    assert.equal(store.state, older);
    assert.deepEqual(store.rows, pending, "a partial shallow join writes no imported server operations to the previous cache");
    append(doc, " local during join");
    await handle.flush();
    assert.equal(store.state, older);
    assert.equal(store.rows.length, pending.length + 1, "genuine local work is still written");
    const received = new LoroDoc();
    received.import(newer);
    received.import(store.rows.at(-1).update);
    assert.equal(received.getText("t").toString(), "original previously saved new root local during join");
    for (const scope of handle.deferredScopes()) {
      const status = doc.fork().importBatch(scope.pieces);
      assert.equal(status.pending?.size ?? 0, 0);
      doc.importBatch(scope.pieces);
      scope.applied();
    }
    assert.equal(handle.hydrationFacts().deferredPieces, 0);
    await handle.flush();
    const saved = new LoroDoc();
    saved.import(store.state.snapshot);
    assert.ok(saved.getText("t").toString().startsWith("original previously saved new root"));
    assert.ok(saved.getText("t").toString().includes("recovered suggestion"));
    assert.ok(saved.getText("t").toString().includes("local during join"));
    assert.deepEqual(store.rows, []);
    assert.equal(store.suggesterState, suggester.state, "secondary scope remains intact");
  } finally {
    handle.close();
  }
});

test("a rebase retry journals edits made before hydration and signals later local writes", async () => {
  const { older, pending } = rebasedCopies();
  const store = storedCopy(older, pending, null, { deferUntilJoin: true });
  const doc = new LoroDoc();
  const events = [];
  const handle = store.persistence.open(doc, {
    hydrated() { events.push("hydrated"); },
    writing() { events.push("writing"); },
    persisted() {},
    failed: assert.fail,
  });
  try {
    append(doc, "before hydration");
    await handle.hydration;
    assert.deepEqual(events, ["hydrated", "writing"]);
    await handle.flush();
    assert.equal(store.state, older);
    assert.equal(store.rows.length, pending.length + 1);
    const recovered = new LoroDoc();
    recovered.import(store.rows.at(-1).update);
    assert.equal(recovered.getText("t").toString(), "before hydration");

    await handle.flush();
    events.length = 0;
    append(doc, " and after flush");
    assert.deepEqual(events, ["writing"], "an empty flush leaves the next local write notification intact");
    await handle.flush();
    recovered.import(store.rows.at(-1).update);
    assert.equal(recovered.getText("t").toString(), "before hydration and after flush");
  } finally {
    handle.close();
  }
});

test("a rebase retry retains concurrent disk rows it did not replay", async () => {
  const { older, newer, pending } = rebasedCopies();
  const store = storedCopy(older, pending, null, { deferUntilJoin: true });
  const { doc, handle } = openCopy(store.persistence);
  try {
    await handle.hydration;
    const otherTab = new LoroDoc();
    otherTab.setPeerId(3n);
    otherTab.import(older.snapshot);
    otherTab.importBatch(pending.map(row => row.update));
    const before = otherTab.oplogVersion();
    append(otherTab, " other tab");
    const late = { id: "other-tab:1", update: otherTab.export({ mode: "update", from: before }) };
    store.appendFromOtherTab(late);

    doc.import(newer);
    const [scope] = handle.deferredScopes();
    doc.importBatch(scope.pieces);
    scope.applied();
    await assert.rejects(handle.flush());
    assert.equal(store.state, older);
    assert.deepEqual(store.rows, [...pending, late]);
  } finally {
    handle.close();
  }
});

function captureIdleCallbacks(t) {
  const idle = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "requestIdleCallback");
  Object.defineProperty(globalThis, "requestIdleCallback", {
    configurable: true,
    value: (callback) => idle.push(callback),
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "requestIdleCallback", original);
    else delete globalThis.requestIdleCallback;
  });
  return idle;
}

function compactionFixture(shallow = false) {
  const seed = new LoroDoc();
  seed.setPeerId(1n);
  append(seed, "base ");
  const record = snapshotRecord(seed);
  if (shallow) record.snapshot = seed.export({ mode: "shallow-snapshot", frontiers: seed.oplogFrontiers() });
  let historicalCut;
  const rows = Array.from({ length: 255 }, (_, index) => {
    const from = seed.oplogVersion();
    append(seed, String(index % 10));
    if (index === 9) historicalCut = { frontiers: seed.oplogFrontiers(), vector: seed.oplogVersion() };
    return { id: String(index).padStart(3, "0"), update: seed.export({ mode: "update", from }) };
  });
  return { seed, record, rows, historicalCut, store: storedCopy(record, rows) };
}

test("idle compaction folds a full delta log into a snapshot and preserves subsequent edits", async (t) => {
  const idle = captureIdleCallbacks(t);
  const { seed, record, store } = compactionFixture();
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.equal(doc.oplogVersion().compare(seed.oplogVersion()), 0);
    append(doc, " before compaction");
    await handle.flush();
    assert.equal(store.rows.length, 256);
    assert.equal(store.state, record);
    assert.equal(idle.length, 1);

    idle.shift()();
    append(doc, " during compaction");
    await handle.flush();
    assert.deepEqual(failures, []);
    assert.equal(store.rows.length, 1);
    const compacted = new LoroDoc();
    compacted.import(store.state.snapshot);
    assert.equal(compacted.getText("t").toString(), seed.getText("t").toString() + " before compaction");
    await assertReopened(store.persistence, doc);

    await handle.discard();
    assert.equal(store.state, undefined);
    assert.deepEqual(store.rows, []);
  } finally {
    handle.close();
  }
});

test("compaction preserves concurrent edits and historical cuts across journal layouts", async (t) => {
  const idle = captureIdleCallbacks(t);
  const journalText = "base " + "0123456789".repeat(25) + "01234";

  for (const shallow of [false, true]) {
    const { seed, record, rows, historicalCut } = compactionFixture(shallow);
    const base = new LoroDoc();
    base.import(record.snapshot);
    const otherTab = seed.fork();
    otherTab.setPeerId(2n);
    otherTab.getText("notes").insert(0, "concurrent note");
    otherTab.commit();
    const remote = otherTab.export({ mode: "update", from: seed.oplogVersion() });
    const expected = otherTab.fork();
    expected.setPeerId(3n);
    append(expected, " local");

    for (const journal of [[...rows], [{ ...rows[0], id: "duplicate" }, ...rows.toReversed()]]) {
      const store = storedCopy(record, journal);
      const writer = openCopy(store.persistence);
      try {
        await writer.handle.hydration;
        assert.deepEqual(writer.failures, []);
        assert.equal(writer.doc.getText("t").toString(), journalText);
        assert.equal(writer.doc.oplogVersion().compare(seed.oplogVersion()), 0);
        writer.doc.setPeerId(3n);
        append(writer.doc, " local");
        await writer.handle.flush();
        assert.equal(idle.length, 1);
        store.appendFromOtherTab({ id: "concurrent", update: remote });

        const assertReload = async () => {
          const reader = openCopy(store.persistence);
          try {
            await reader.handle.hydration;
            assert.deepEqual(reader.failures, []);
            assert.equal(reader.doc.getText("t").toString(), journalText + " local");
            assert.equal(reader.doc.getText("notes").toString(), "concurrent note");
            assert.equal(reader.doc.oplogVersion().compare(expected.oplogVersion()), 0);
            assert.equal(reader.doc.isShallow(), shallow);
            if (shallow) assert.equal(reader.doc.shallowSinceVV().compare(base.shallowSinceVV()), 0);

            const historical = reader.doc.fork();
            historical.checkout(historicalCut.frontiers);
            assert.equal(historical.getText("t").toString(), "base 0123456789");
            assert.equal(historical.getText("notes").toString(), "");
            assert.equal(historical.version().compare(historicalCut.vector), 0);
          } finally {
            reader.handle.close();
          }
        };

        await assertReload();
        idle.shift()();
        await writer.handle.flush();
        assert.deepEqual(writer.failures, []);
        assert.deepEqual(store.rows, []);
        assert.equal(VersionVector.decode(store.state.vector).compare(expected.oplogVersion()), 0);
        await assertReload();
      } finally {
        writer.handle.close();
      }
    }
  }
});

test("a corrupt snapshot can be discarded and replaced by a recovered copy", async () => {
  const corrupt = { version: 3, snapshot: Uint8Array.of(1, 2, 3) };
  const store = storedCopy(corrupt);
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.equal(failures.length, 1);
    assert.equal(store.state, corrupt);
    assert.equal(doc.getText("t").toString(), "");
    await handle.discard();
  } finally {
    handle.close();
  }

  const recovered = openCopy(store.persistence);
  try {
    await recovered.handle.hydration;
    assert.deepEqual(recovered.failures, []);
    append(recovered.doc, "recovered from server");
    await recovered.handle.flush();
    await assertReopened(store.persistence, recovered.doc);
  } finally {
    recovered.handle.close();
  }
});

test("pagehide starts persisting a dirty copy before the debounce fires", async (t) => {
  const target = new EventTarget();
  for (const method of ["addEventListener", "removeEventListener"]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, method);
    Object.defineProperty(globalThis, method, {
      configurable: true,
      value: target[method].bind(target),
    });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, method, original);
      else delete globalThis[method];
    });
  }

  const seed = new LoroDoc();
  append(seed, "saved");
  const store = storedCopy(snapshotRecord(seed));
  const doc = new LoroDoc();
  let writes = 0;
  const saved = Promise.withResolvers();
  const handle = store.persistence.open(doc, {
    hydrated() {},
    writing() { writes++; },
    failed: saved.reject,
    persisted: saved.resolve,
  });
  try {
    await handle.hydration;
    append(doc, " before pagehide");
    assert.deepEqual(store.rows, []);
    const beforeHide = writes;
    target.dispatchEvent(new Event("pagehide"));
    assert.ok(writes > beforeHide, "a write starts synchronously on pagehide");
    await saved.promise;
    assert.equal(store.rows.length, 1);
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});

test("a read blocked by another connection gives up at the deadline and keeps the stored copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const seed = new LoroDoc();
  append(seed, "saved");
  const record = snapshotRecord(seed);
  const bytes = record.snapshot.slice();
  const from = seed.oplogVersion();
  append(seed, " and more");
  const rows = [{ id: "first", update: seed.export({ mode: "update", from }) }];
  let release;
  const blocker = new Promise((resolve) => { release = resolve; });
  // The separate suggester copy is behind the same lock.
  const suggester = { identity: { ...identity, access: "suggester" }, state: snapshotRecord(seed) };
  const store = storedCopy(record, rows, null, { lock: blocker, suggester });
  const doc = new LoroDoc();
  const failures = [];
  let hydrated = 0;
  const handle = store.persistence.open(doc, {
    hydrated() { hydrated += 1; },
    writing() {},
    persisted() {},
    failed(error) { failures.push(error); },
  });
  try {
    // Let the open and the first blocked read reach their deadline timer.
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(10_000);
    // Both reads share one deadline, so the second gets no further ten seconds.
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    await handle.hydration;
    const facts = handle.hydrationFacts();
    assert.equal(facts.failed, true);
    assert.equal(facts.failedCopyPreserved, true);
    // The suggester read is skipped once the shared deadline is spent, so it
    // reports no second failure.
    assert.equal(facts.secondaryError, "");
    assert.equal(failures.length, 1);
    assert.equal(facts.deadlineMissed, true);
    assert.equal(hydrated, 0);

    release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(failures.length, 1);
    assert.equal(doc.oplogVersion().length(), 0);
    assert.equal(store.state, record);
    assert.deepEqual(store.state.snapshot, bytes);
    assert.equal(store.rows, rows);
  } finally {
    handle.close();
  }
});

test("a failed read that is not a deadline still reads the suggester copy", async () => {
  const corrupt = { version: 3, snapshot: Uint8Array.of(1, 2, 3) };
  const suggester = { identity: { ...identity, access: "suggester" }, state: corrupt };
  const store = storedCopy(corrupt, [], null, { suggester });
  const { handle, doc } = openCopy(store.persistence);
  try {
    await handle.hydration;
    const facts = handle.hydrationFacts();
    assert.equal(facts.failed, true);
    assert.equal(facts.failedCopyPreserved, true);
    // The suggester copy is attempted, so its own failure is reported.
    assert.ok(facts.secondaryError);
    assert.equal(doc.oplogVersion().length(), 0);
  } finally {
    handle.close();
  }
});

test("a read that finishes before the deadline hydrates normally and clears its timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const armed = [];
  const cleared = new Set();
  const schedule = globalThis.setTimeout;
  const cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    const id = schedule(callback, delay, ...args);
    if (delay === 10_000) armed.push(id);
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (id) => {
    cleared.add(id);
    return cancel(id);
  });
  const seed = new LoroDoc();
  append(seed, "saved");
  const store = storedCopy(snapshotRecord(seed));
  const doc = new LoroDoc();
  const failures = [];
  let hydrated = 0;
  const handle = store.persistence.open(doc, {
    hydrated() { hydrated += 1; },
    writing() {},
    persisted() {},
    failed(error) { failures.push(error); },
  });
  try {
    await handle.hydration;
    assert.ok(armed.length > 0, "the reads were bounded by a deadline timer");
    assert.deepEqual(armed.filter((id) => !cleared.has(id)), []);
    assert.equal(handle.hydrationFacts().failed, false);
    assert.deepEqual(failures, []);
    assert.equal(hydrated, 1);
    assert.equal(doc.getText("t").toString(), "saved");
  } finally {
    handle.close();
  }
});

test("hydration moves a legacy identity and preserves its full history through the next save", async () => {
  const seed = new LoroDoc();
  append(seed, "legacy history");
  const legacy = projectIdentity({
    server: identity.origin,
    slug: "legacy-project",
    createdAt: "2026-01-01T00:00:00Z",
  });
  assert.notEqual(projectIdentityKey(identity), projectIdentityKey(legacy));
  const previous = seed.export({ mode: "update" });
  const store = storedCopy(previous, [], legacy);
  const { doc, handle, failures } = openCopy(store.persistence);
  try {
    assert.equal(store.state, undefined);
    assert.equal(store.legacyState, previous);
    await handle.hydration;
    assert.deepEqual(failures, []);
    assert.equal(store.legacyState, undefined);
    assert.equal(store.state, previous);
    assert.equal(doc.oplogVersion().compare(seed.oplogVersion()), 0);
    append(doc, " plus offline edit");
    await handle.flush();
    assert.equal(store.state.version, 3);
    assert.equal(store.legacyState, undefined);
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});

test("legacy migration keeps the snapshot and rows together across a failed read", async () => {
  const legacy = projectIdentity({
    server: identity.origin,
    slug: "legacy-incremental-project",
    createdAt: "2026-01-01T00:00:00Z",
  });
  const previousKey = projectIdentityKey(legacy);
  const seed = new LoroDoc();
  append(seed, "legacy snapshot");
  const record = snapshotRecord(seed);
  const from = seed.oplogVersion();
  append(seed, " and legacy delta");
  const row = {
    project: previousKey,
    id: "first",
    update: seed.export({ mode: "update", from }),
  };
  const store = storedCopy(record, [row], legacy);
  store.failNextUpdateRead(new DOMException("Could not read legacy updates", "UnknownError"));
  const { handle } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.equal(handle.hydrationFacts().failed, true);
    assert.equal(store.state, undefined);
    assert.equal(store.legacyState, record);
    assert.deepEqual(store.rows, [row]);
  } finally {
    handle.close();
  }

  await assertReopened(store.persistence, seed);
  assert.equal(store.legacyState, undefined);
  assert.equal(store.state, record);
  assert.deepEqual(store.rows, [{ ...row, project: projectIdentityKey(identity) }]);
  await assertReopened(store.persistence, seed);
});

test("a committed legacy migration preserves the copy even if its snapshot cannot decode", async () => {
  const legacy = projectIdentity({ server: identity.origin, slug: "legacy", createdAt: "2026-01-01T00:00:00Z" });
  const record = { version: 3, snapshot: Uint8Array.of(1, 2, 3) };
  const store = storedCopy(record, [], legacy);
  const { handle } = openCopy(store.persistence);
  try {
    await handle.hydration;
    assert.equal(handle.hydrationFacts().failed, true);
    assert.equal(handle.hydrationFacts().failedCopyPreserved, true);
    await assert.rejects(handle.flush());
    assert.equal(store.state, record);
    assert.equal(store.legacyState, undefined);
  } finally {
    handle.close();
  }
});

test("an aborted idle compaction reports failure and retries with the full update log", async (t) => {
  const idle = captureIdleCallbacks(t);
  const { record, store } = compactionFixture();
  const failures = [];
  const saved = [];
  const { doc, handle } = openCopy(store.persistence, failures, () => saved.push("saved"));
  try {
    await handle.hydration;
    append(doc, " durable edit");
    await handle.flush();
    const pending = store.rows;
    assert.equal(pending.length, 256);

    const error = new DOMException("Aborted", "AbortError");
    store.abortNextWrite(error);
    idle.shift()();
    await handle.flush();
    assert.deepEqual(failures, [error]);
    assert.equal(store.state, record);
    assert.equal(store.rows, pending);
    await assertReopened(store.persistence, doc);

    assert.deepEqual(saved, ["saved"]);
    store.abortNextWrite(error);
    await assert.rejects(handle.flush(), { name: "AbortError" });
    assert.deepEqual(saved, ["saved"]);
    assert.equal(store.rows, pending);

    await handle.flush();
    assert.deepEqual(failures, [error, error]);
    assert.deepEqual(saved, ["saved", "saved"]);
    assert.deepEqual(store.rows, []);
    await assertReopened(store.persistence, doc);
  } finally {
    handle.close();
  }
});
