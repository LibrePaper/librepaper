import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText, VersionVector } from "loro-crdt";
import { forgetProject, localProject, localProjects, markShellReady, openOfflineDatabase, rememberProject, rememberSuggesterRole } from "../../src/lib/offline-projects.js";
import { durableProjectPersistence } from "../../src/lib/offline-persistence.js";
import { createProjectSession } from "../../src/lib/project-session.js";
import { projectIdentity, projectIdentityKey, SUGGESTER_ACCESS } from "../../src/lib/project-identity.js";
import { archivePreviousSource, readPreviousSource } from "../../src/lib/reader/offline-recovery.js";
import { unzip } from "../../src/lib/zip.js";

const blockedIndexedDB = {
  open() {
    const request = {};
    queueMicrotask(() => request.onblocked?.());
    return request;
  },
};

let failure = null;
const persistence = durableProjectPersistence({ origin: "https://example.test", slug: "paper", createdAt: "now" }, blockedIndexedDB);
const opened = persistence.open({}, {
  writing() {},
  hydrated() { throw new Error("blocked storage must not report hydration"); },
  failed(error) { failure = error; },
});
await opened.hydration;
assert.match(failure?.message || "", /blocked by another tab/);
opened.close();

// A blocked request can still succeed after another tab releases the
// database. That late connection must be closed, never handed to a caller.
{
  let request;
  let closes = 0;
  const opening = openOfflineDatabase({ open: () => (request = {}) });
  request.onblocked();
  await assert.rejects(opening, /blocked by another tab/);
  request.result = { close: () => { closes++; } };
  request.onsuccess();
  assert.equal(closes, 1);
}

// A small stand-in for the IndexedDB calls forgetProject makes. Requests finish
// on a later turn of the event loop, and a transaction completes once nothing
// is left pending, as in a browser.
function fakeIndexedDB() {
  let database = null;
  return {
    open() {
      const request = {};
      setImmediate(() => {
        if (!database) {
          database = fakeDatabase();
          request.result = database;
          request.onupgradeneeded?.();
        }
        request.result = database;
        request.onsuccess?.();
      });
      return request;
    },
  };
}

function fakeDatabase() {
  const stores = new Map();
  return {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name, options = {}) {
      const store = { keyPath: options.keyPath, rows: new Map(), indexes: new Map() };
      stores.set(name, store);
      return { createIndex(indexName, keyPath) { store.indexes.set(indexName, keyPath); } };
    },
    transaction() {
      return fakeTransaction((name) => stores.get(name));
    },
    close() {},
  };
}

function fakeTransaction(lookup) {
  const transaction = { oncomplete: null, onabort: null, onerror: null, error: null };
  let pending = 0;
  let done = false;
  const perform = (action) => {
    const request = {};
    pending += 1;
    setImmediate(() => {
      let result;
      try {
        result = action();
      } catch (error) {
        request.error = error;
        request.onerror?.({});
        finish();
        return;
      }
      request.result = result;
      request.onsuccess?.({});
      finish();
    });
    return request;
  };
  const finish = () => {
    pending -= 1;
    if (pending !== 0) return;
    setImmediate(() => {
      if (pending !== 0 || done) return;
      done = true;
      transaction.oncomplete?.({});
    });
  };
  transaction.objectStore = (name) => fakeStore(lookup(name), perform);
  return transaction;
}

function fakeStore(store, perform) {
  const keyOf = (value, key) => {
    if (store.keyPath === undefined) return JSON.stringify(key);
    if (Array.isArray(store.keyPath)) return JSON.stringify(store.keyPath.map((part) => value[part]));
    return JSON.stringify(value[store.keyPath]);
  };
  const rows = () => [...store.rows.values()].map((row) => row.value);
  return {
    get: (key) => perform(() => store.rows.get(JSON.stringify(key))?.value),
    getAll: () => perform(() => rows()),
    put: (value, key) => perform(() => { store.rows.set(keyOf(value, key), { value }); }),
    add: (value) => perform(() => { store.rows.set(keyOf(value), { value }); }),
    delete: (key) => perform(() => { store.rows.delete(JSON.stringify(key)); }),
    index: (name) => ({
      getAll: (wanted) => perform(() => rows().filter((value) => value[store.indexes.get(name)] === wanted)),
      count: (wanted) => perform(() => rows().filter((value) => value[store.indexes.get(name)] === wanted).length),
    }),
  };
}

function openFake(indexedDB_) {
  return new Promise((resolve, reject) => {
    const request = indexedDB_.open("librepaper-offline-v2", 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "key" });
      request.result.createObjectStore("states");
      request.result.createObjectStore("updates", { keyPath: ["project", "id"] }).createIndex("project", "project");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readStore(database, store, method, ...args) {
  return new Promise((resolve, reject) => {
    const request = database.transaction([store], "readonly").objectStore(store)[method](...args);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// A confirmed downgrade updates only the existing canonical record and
// keeps both its offline shell and the previous role's source intact.
{
  const indexedDB_ = fakeIndexedDB();
  const database = await openFake(indexedDB_);
  const documentId = "1f3ee111-1111-4111-8111-111111111111";
  const missingId = "1f3ee222-2222-4222-8222-222222222222";
  const identity = projectIdentity({ documentId });
  const scopedKey = projectIdentityKey({ ...identity, access: SUGGESTER_ACCESS });
  const otherOrigin = { ...identity, origin: "https://elsewhere.example" };
  const legacy = projectIdentity({ server: identity.origin, slug: "older", createdAt: "2024-01-01" });
  const editorRecord = {
    key: projectIdentityKey(identity), identity, prepared: true,
    preparedAt: "2025-02-01", shellReady: true, shellBuild: "cached-build",
    document: { slug: "paper", document_id: documentId, title: "Paper", role: "editor", can_edit: true,
      can_moderate: true, can_see_sharing: true, docs_origin: "https://preview.example" },
  };
  const otherRecord = { ...editorRecord, key: projectIdentityKey(otherOrigin), identity: otherOrigin, preparedAt: "2025-02-02" };
  const legacyRecord = { key: projectIdentityKey(legacy), identity: legacy, prepared: true, preparedAt: "2025-01-01" };
  const unprepared = { key: "unprepared", identity, prepared: false, preparedAt: "2025-04-01", document: { slug: "draft" } };
  const snapshot = { version: 3, snapshot: new Uint8Array([1]) };
  const oldRow = { project: editorRecord.key, id: "local:1", update: new Uint8Array([2]) };

  const transaction = database.transaction(["projects", "states", "updates"], "readwrite");
  const seeded = new Promise(resolve => { transaction.oncomplete = resolve; });
  for (const record of [legacyRecord, editorRecord, otherRecord, unprepared]) {
    transaction.objectStore("projects").put(record);
  }
  transaction.objectStore("states").put(snapshot, editorRecord.key);
  transaction.objectStore("updates").put(oldRow);
  await seeded;

  await rememberSuggesterRole({ document_id: documentId, role: "editor" }, indexedDB_);
  await rememberSuggesterRole({ role: "suggester" }, indexedDB_);
  await rememberSuggesterRole({ document_id: missingId, role: "suggester" }, indexedDB_);
  assert.deepEqual(await readStore(database, "projects", "getAll"), [legacyRecord, editorRecord, otherRecord, unprepared]);

  await rememberSuggesterRole({ document_id: documentId, role: "suggester" }, indexedDB_);
  const downgraded = { ...editorRecord, document: { ...editorRecord.document, role: "suggester",
    can_edit: false, can_moderate: false, can_see_sharing: false } };
  assert.deepEqual(await localProjects(indexedDB_), [otherRecord, downgraded, legacyRecord],
    "offline projects are prepared copies sorted newest first");
  assert.deepEqual(await localProject({ server: identity.origin, slug: "paper" }, indexedDB_), downgraded);
  assert.deepEqual(await localProject({ server: otherOrigin.origin, slug: "paper" }, indexedDB_), otherRecord,
    "a matching UUID at another origin remains an editor copy");
  assert.deepEqual(await localProject({ server: identity.origin, slug: "older" }, indexedDB_), legacyRecord);
  assert.equal(await localProject({ server: "https://wrong.example", slug: "paper" }, indexedDB_), null);
  assert.equal(await localProject({ server: identity.origin, slug: "draft" }, indexedDB_), null);
  await assert.rejects(localProject({ server: "invalid-origin", slug: "paper" }, indexedDB_), TypeError);

  assert.equal(await readStore(database, "projects", "get", scopedKey), undefined);
  assert.equal(await readStore(database, "states", "get", scopedKey), undefined);
  assert.deepEqual(await readStore(database, "states", "get", editorRecord.key), snapshot);
  assert.deepEqual(await readStore(database, "updates", "getAll"), [oldRow]);
}

// Recovery reads the previous UUID copy and its pending updates without
// disclosing the current role's cache or modifying either store.
{
  const indexedDB_ = fakeIndexedDB();
  const database = await openFake(indexedDB_);
  const documentId = "c4c1c4c1-1111-4444-8111-111111111111";
  const scopedOnlyId = "c4c1c4c1-2222-4444-8222-222222222222";
  const keyFor = (id, access = "", server = undefined) =>
    projectIdentityKey(projectIdentity({ documentId: id, access, server }));
  const key = keyFor(documentId);
  function addText(doc, id, path, source) {
    const text = doc.getMap("files").setContainer(id, new LoroText());
    text.insert(0, source);
    doc.getMap("paths").set(id, path);
    return text;
  }

  const previous = new LoroDoc();
  const main = addText(previous, "main", "paper.md", "Saved");
  const longPath = `chapters/${"x".repeat(205)}.md`;
  addText(previous, "long", longPath, "Long but recoverable");
  addText(previous, "traversal", "../outside.md", "Traversal");
  addText(previous, "absolute", "/outside.md", "Absolute");
  addText(previous, "too-long", `${"é".repeat(32768)}.md`, "Exceeds the ZIP name limit");
  previous.commit();
  const snapshot = previous.export({ mode: "snapshot" });
  const baseline = previous.oplogVersion();
  main.insert(main.length, " with embedded edits");
  previous.commit();
  const embedded = previous.export({ mode: "update", from: baseline });
  const afterEmbedded = previous.oplogVersion();
  main.insert(main.length, " and pending edits");
  previous.commit();

  const scoped = new LoroDoc();
  const scopedText = addText(scoped, "main", "paper.md", "Scoped snapshot");
  scoped.commit();
  const scopedSnapshot = scoped.export({ mode: "snapshot" });
  const scopedBaseline = scoped.oplogVersion();
  scopedText.insert(scopedText.length, " with scoped pending edits");
  scoped.commit();

  const transaction = database.transaction(["states", "updates"], "readwrite");
  const seeded = new Promise(resolve => { transaction.oncomplete = resolve; });
  const states = transaction.objectStore("states");
  const updates = transaction.objectStore("updates");
  states.put({ version: 2, snapshot, updates: [embedded] }, key);
  updates.put({ project: key, id: "previous:1", update: previous.export({ mode: "update", from: afterEmbedded }) });
  for (const scopedKey of [keyFor(documentId, SUGGESTER_ACCESS), keyFor(scopedOnlyId, SUGGESTER_ACCESS),
    keyFor(scopedOnlyId, "", "https://other.example")]) {
    states.put({ version: 3, snapshot: scopedSnapshot }, scopedKey);
    updates.put({ project: scopedKey, id: "scoped:1", update: scoped.export({ mode: "update", from: scopedBaseline }) });
  }
  await seeded;

  const readCache = () => Promise.all(["projects", "states", "updates"].map(store => readStore(database, store, "getAll")));
  const before = structuredClone(await readCache());
  const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDB_ });
  try {
    const recovered = await readPreviousSource(documentId);
    assert.equal(recovered.version.compare(previous.oplogVersion()), 0, "the recovery vector includes the pending changes");
    const expected = { "paper.md": "Saved with embedded edits and pending edits", [longPath]: "Long but recoverable" };
    assert.deepEqual(recovered.files, expected, "only safe paths from the previous copy are exported");
    const entries = await unzip(archivePreviousSource(recovered.files));
    const decoder = new TextDecoder();
    assert.deepEqual(Object.fromEntries(entries.map(({ path, bytes }) => [path, decoder.decode(bytes)])), expected);
    assert.equal(await readPreviousSource(scopedOnlyId), null, "neither a scoped copy nor another origin is a recovery fallback");
    assert.equal(await readPreviousSource("missing"), null);
    assert.equal(await readPreviousSource(""), null);
    assert.deepEqual(await readCache(), before, "recovery leaves metadata, snapshots and pending rows intact");
  } finally {
    if (originalIndexedDB) Object.defineProperty(globalThis, "indexedDB", originalIndexedDB);
    else delete globalThis.indexedDB;
  }
}

// forgetProject removes only one project's record, so it no longer opens offline.
// Its saved state and updates stay, since they may hold edits not yet sent, and
// another project's rows are left as they were.
{
  const indexedDB_ = fakeIndexedDB();
  const server = "https://example.test";
  const mine = { server, documentId: "11111111-1111-4111-8111-111111111111", slug: "paper", createdAt: "" };
  const theirs = { server, documentId: "22222222-2222-4222-8222-222222222222", slug: "paper", createdAt: "" };
  const mineKey = projectIdentityKey(projectIdentity(mine));
  const theirsKey = projectIdentityKey(projectIdentity(theirs));

  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["projects", "states", "updates"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("projects").put({ key: mineKey, prepared: true });
  seeding.objectStore("projects").put({ key: theirsKey, prepared: true });
  seeding.objectStore("states").put({ version: 3 }, mineKey);
  seeding.objectStore("states").put({ version: 3 }, theirsKey);
  seeding.objectStore("updates").put({ project: mineKey, id: "tab:1", update: new Uint8Array([1]) });
  seeding.objectStore("updates").put({ project: mineKey, id: "tab:2", update: new Uint8Array([2]) });
  seeding.objectStore("updates").put({ project: theirsKey, id: "tab:1", update: new Uint8Array([3]) });
  await seeded;

  await forgetProject(mine, indexedDB_);

  assert.equal(await readStore(database, "projects", "get", mineKey), undefined);
  assert.ok(await readStore(database, "states", "get", mineKey));
  assert.deepEqual(
    (await readStore(database, "updates", "getAll")).filter((row) => row.project === mineKey).map((row) => row.id),
    ["tab:1", "tab:2"],
  );
  assert.ok(await readStore(database, "projects", "get", theirsKey));
  assert.ok(await readStore(database, "states", "get", theirsKey));
}

// Remembering a project again keeps its shell marked as cached, and
// markShellReady sets that mark on the record that exists.
{
  const indexedDB_ = fakeIndexedDB();
  const server = "https://example.test";
  const metadata = { server, document_id: "33333333-3333-4333-8333-333333333333", slug: "paper", created_at: "" };
  const identity = { server, documentId: metadata.document_id, slug: "paper", createdAt: "" };
  const key = projectIdentityKey(projectIdentity(identity));

  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3 }, key);
  await seeded;

  assert.equal((await rememberProject(metadata, indexedDB_)).shellReady, undefined);
  await markShellReady(identity, indexedDB_);
  assert.equal((await rememberProject(metadata, indexedDB_)).shellReady, true);
  assert.equal((await readStore(database, "projects", "get", key)).shellReady, true);
}

// A shell cached by an older build is not ready for a newer one: the newer build
// has chunks the old cache lacks, so remembering the project clears the mark.
{
  const indexedDB_ = fakeIndexedDB();
  const server = "https://example.test";
  const metadata = { server, document_id: "55555555-5555-4555-8555-555555555555", slug: "build", created_at: "" };
  const identity = { server, documentId: metadata.document_id, slug: "build", createdAt: "" };
  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3 }, projectIdentityKey(projectIdentity(identity)));
  await seeded;
  globalThis.__APP_VERSION__ = "0.0.68";
  try {
    await rememberProject(metadata, indexedDB_);
    await markShellReady(identity, indexedDB_);
    assert.equal((await rememberProject(metadata, indexedDB_)).shellReady, true);
    globalThis.__APP_VERSION__ = "0.0.69";
    assert.equal((await rememberProject(metadata, indexedDB_)).shellReady, undefined);
  } finally {
    delete globalThis.__APP_VERSION__;
  }
}

// The documents origin is remembered with the project, so a cached open can
// show the preview. Metadata without one stores none.
{
  const indexedDB_ = fakeIndexedDB();
  const server = "https://example.test";
  const metadata = { server, document_id: "44444444-4444-4444-8444-444444444444", slug: "origin", created_at: "" };
  const key = projectIdentityKey(projectIdentity({ server, documentId: metadata.document_id, slug: "origin", createdAt: "" }));
  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3 }, key);
  await seeded;

  const without = await rememberProject(metadata, indexedDB_);
  assert.equal("docs_origin" in without.document, false);
  const withOrigin = await rememberProject({ ...metadata, docs_origin: "https://docs.example.test" }, indexedDB_);
  assert.equal(withOrigin.document.docs_origin, "https://docs.example.test");
  assert.equal((await readStore(database, "projects", "get", key)).document.docs_origin, "https://docs.example.test");
}

// A browser that joined a trimmed server copy keeps working offline: its stored
// copy reopens with the edits, and the server's shallow base still joins.
{
  const indexedDB_ = fakeIndexedDB();
  const identity = projectIdentity({ server: "https://example.test", documentId: "66666666-6666-4666-8666-666666666666", slug: "trim", createdAt: "" });
  const quiet = { writing() {}, persisted() {}, hydrated() {}, failed(error) { throw error; } };
  const serverDoc = new LoroDoc();
  serverDoc.setPeerId(1n);
  const serverText = serverDoc.getText("t");
  for (let i = 0; i < 50; i++) { serverText.insert(serverText.length, "x"); serverDoc.commit(); }
  const base = serverDoc.export({ mode: "shallow-snapshot", frontiers: serverDoc.oplogFrontiers() });

  const first = new LoroDoc();
  first.setPeerId(2n);
  first.import(base);
  first.getText("t").insert(0, "hello");
  first.commit();
  const writer = durableProjectPersistence(identity, indexedDB_).open(first, quiet);
  await writer.hydration;
  await writer.flush();
  first.getText("t").insert(0, "!");
  first.commit();
  await writer.flush();
  const expected = first.getText("t").toString();
  writer.close();

  const reader = new LoroDoc();
  reader.setPeerId(3n);
  const reopened = durableProjectPersistence(identity, indexedDB_).open(reader, quiet);
  await reopened.hydration;
  assert.equal(reader.getText("t").toString(), expected);
  assert.equal(reopened.hydrationFacts().discarded, false);
  reader.import(base);
  const compare = reader.oplogVersion().compare(serverDoc.oplogVersion());
  assert.ok(compare === 0 || compare === 1, `server base did not join: ${compare}`);
  reopened.close();
}

// A stored copy written by the old code, an update export of a shallow document
// plus a delta row, cannot be joined. It is discarded instead of poisoning the
// live doc, and the next flush replaces it so the session joins on reopen.
{
  const indexedDB_ = fakeIndexedDB();
  const identity = projectIdentity({ server: "https://example.test", documentId: "77777777-7777-4777-8777-777777777777", slug: "poisoned", createdAt: "" });
  const key = projectIdentityKey(identity);
  const quiet = { writing() {}, persisted() {}, hydrated() {}, failed(error) { throw error; } };
  const serverDoc = new LoroDoc();
  serverDoc.setPeerId(1n);
  const serverText = serverDoc.getText("t");
  for (let i = 0; i < 50; i++) { serverText.insert(serverText.length, "x"); serverDoc.commit(); }
  const base = serverDoc.export({ mode: "shallow-snapshot", frontiers: serverDoc.oplogFrontiers() });

  const first = new LoroDoc();
  first.setPeerId(2n);
  first.import(base);
  first.getText("t").insert(0, "hello");
  first.commit();
  const oldMerging = new LoroDoc();
  oldMerging.import(first.export({ mode: "update" }));
  const poisoned = oldMerging.export({ mode: "update" });
  const persisted = first.oplogVersion().encode();
  // "hello" was typed online, so the server holds it; the old snapshot above
  // lost it locally (it is empty), and only the later "!" row is worth replaying.
  const helloOnServer = first.export({ mode: "update", from: serverDoc.oplogVersion() });
  first.getText("t").insert(0, "!");
  first.commit();
  const row = first.export({ mode: "update", from: VersionVector.decode(persisted) });

  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states", "updates"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3, snapshot: poisoned, vector: oldMerging.oplogVersion().encode() }, key);
  seeding.objectStore("updates").put({ project: key, id: "old:000000000001", update: row, bytes: row.byteLength, vector: first.oplogVersion().encode() });
  await seeded;

  const reader = new LoroDoc();
  reader.setPeerId(3n);
  const opened = durableProjectPersistence(identity, indexedDB_).open(reader, quiet);
  await opened.hydration;
  assert.equal(reader.getText("t").length, 0);
  const facts = opened.hydrationFacts();
  assert.equal(facts.discarded, true);
  assert.ok(facts.pendingPeers > 0);
  assert.ok(facts.deferredPieces > 0);
  // Empty flushes during hydration cannot discard or replace deferred bytes.
  await opened.flush();
  const peek = durableProjectPersistence(identity, indexedDB_).open(new LoroDoc(), quiet);
  await peek.hydration;
  assert.equal(peek.hydrationFacts().deferredPieces, facts.deferredPieces, "the rows survive until replay");
  peek.close();
  opened.close();
  const encode = (bytes) => btoa(String.fromCharCode(...bytes));
  let unjoinable;
  const makeSession = () => createProjectSession({
    send() {}, onState() {}, presenceId: () => "deferred-recovery",
    onUnjoinable: (info) => { unjoinable = info; },
    persistence: { open: (doc, events) => durableProjectPersistence(identity, indexedDB_).open(doc, events) },
  });
  const terminal = makeSession();
  await terminal.rows({ protocol: "librepaper.room.v3", vector: encode(serverDoc.oplogVersion().encode()), updates: [] });
  assert.deepEqual(unjoinable, { empty: false }, "a terminal short join retains the unresolved stored copy");
  terminal.leave();
  const afterShort = durableProjectPersistence(identity, indexedDB_).open(new LoroDoc(), quiet);
  await afterShort.hydration;
  assert.ok(afterShort.hydrationFacts().deferredPieces > 0);
  afterShort.close();

  const editing = makeSession();
  await editing.start({ protocol: "librepaper.room.v3", vector: encode(serverDoc.oplogVersion().encode()), base: encode(base), updates: [] });
  assert.equal(editing.joinTrace().deferredReplayed, "pending");
  const unrelated = editing.addText("unrelated.md", "survives recovery");
  await editing.persist();
  editing.leave();

  const recovered = makeSession();
  await recovered.start({ protocol: "librepaper.room.v3", vector: encode(serverDoc.oplogVersion().encode()), base: encode(base), updates: [encode(helloOnServer)] });
  assert.ok(recovered.doc.getText("t").toString().startsWith("!hello"), recovered.doc.getText("t").toString());
  assert.equal(recovered.doc.getMap("files").get(unrelated)?.toString(), "survives recovery");
  await recovered.persist();
  recovered.leave();

  const finalDoc = new LoroDoc();
  const again = durableProjectPersistence(identity, indexedDB_).open(finalDoc, quiet);
  await again.hydration;
  assert.equal(again.hydrationFacts().discarded, false);
  assert.ok(finalDoc.getText("t").toString().startsWith("!hello"));
  assert.equal(finalDoc.getMap("files").get(unrelated)?.toString(), "survives recovery");
  again.close();
}

// A browser whose first stored copy was written while its document was still
// empty joins a shallow base later. Its next delta would depend on trimmed
// history, so the copy is replaced and reopens joined.
{
  const indexedDB_ = fakeIndexedDB();
  const identity = projectIdentity({ server: "https://example.test", documentId: "88888888-8888-4888-8888-888888888888", slug: "empty-first", createdAt: "" });
  const quiet = { writing() {}, persisted() {}, hydrated() {}, failed(error) { throw error; } };
  const serverDoc = new LoroDoc();
  serverDoc.setPeerId(1n);
  const serverText = serverDoc.getText("t");
  for (let i = 0; i < 50; i++) { serverText.insert(serverText.length, "x"); serverDoc.commit(); }
  const base = serverDoc.export({ mode: "shallow-snapshot", frontiers: serverDoc.oplogFrontiers() });

  const live = new LoroDoc();
  live.setPeerId(2n);
  const writer = durableProjectPersistence(identity, indexedDB_).open(live, quiet);
  await writer.hydration;
  await writer.flush();
  live.import(base);
  live.getText("t").insert(0, "hello");
  live.commit();
  await writer.flush();
  writer.close();

  const reader = new LoroDoc();
  reader.setPeerId(3n);
  const reopened = durableProjectPersistence(identity, indexedDB_).open(reader, quiet);
  await reopened.hydration;
  assert.equal(reopened.hydrationFacts().discarded, false);
  assert.equal(reader.getText("t").toString(), live.getText("t").toString());
  reopened.close();
}

// The capability flags the server sends are kept with the project, so a cached
// open can check them against the live document when it reconnects.
{
  const indexedDB_ = fakeIndexedDB();
  const server = "https://example.test";
  const metadata = {
    server,
    document_id: "66666666-6666-4666-8666-666666666666",
    slug: "flags",
    created_at: "",
    role: "editor",
    can_edit: true,
    can_moderate: true,
    can_see_sharing: false,
  };
  const key = projectIdentityKey(projectIdentity({ server, documentId: metadata.document_id, slug: "flags", createdAt: "" }));
  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3 }, key);
  await seeded;

  const record = await rememberProject(metadata, indexedDB_);
  assert.equal(record.document.can_moderate, true);
  assert.equal(record.document.can_see_sharing, false);
  assert.equal(record.document.can_edit, true);
  const stored = await readStore(database, "projects", "get", key);
  assert.equal(stored.document.can_moderate, true);
  assert.equal(stored.document.can_see_sharing, false);

  // Metadata without the flags stores false, not a missing value.
  const bare = await rememberProject({ ...metadata, can_moderate: undefined, can_see_sharing: undefined }, indexedDB_);
  assert.equal(bare.document.can_moderate, false);
  assert.equal(bare.document.can_see_sharing, false);
}

// Delta rows come back ordered by key, not by causal order. Row B depends on row
// A but sorts first here, so it is pending when read alone. The copy is judged
// once every piece is in, so it still loads with both edits.
{
  const indexedDB_ = fakeIndexedDB();
  const identity = projectIdentity({ server: "https://example.test", documentId: "99999999-9999-4999-8999-999999999999", slug: "out-of-order", createdAt: "" });
  const key = projectIdentityKey(identity);
  const quiet = { writing() {}, persisted() {}, hydrated() {}, failed(error) { throw error; } };

  const writer = new LoroDoc();
  writer.setPeerId(2n);
  writer.getText("t").insert(0, "hello");
  writer.commit();
  const snapshot = writer.export({ mode: "snapshot" });
  const afterSnapshot = writer.oplogVersion().encode();
  writer.getText("t").insert(0, "!");
  writer.commit();
  const rowA = writer.export({ mode: "update", from: VersionVector.decode(afterSnapshot) });
  const afterA = writer.oplogVersion().encode();
  writer.getText("t").insert(1, "?");
  writer.commit();
  const rowB = writer.export({ mode: "update", from: VersionVector.decode(afterA) });

  const database = await openFake(indexedDB_);
  const seeding = database.transaction(["states", "updates"], "readwrite");
  const seeded = new Promise((resolve) => { seeding.oncomplete = resolve; });
  seeding.objectStore("states").put({ version: 3, snapshot, vector: afterSnapshot }, key);
  // B is stored first: the fake returns rows in insertion order, so B (which
  // depends on A) reaches hydration before A does.
  seeding.objectStore("updates").put({ project: key, id: "aaaa:000000000001", update: rowB, bytes: rowB.byteLength, vector: writer.oplogVersion().encode() });
  seeding.objectStore("updates").put({ project: key, id: "zzzz:000000000001", update: rowA, bytes: rowA.byteLength, vector: afterA });
  await seeded;

  const reader = new LoroDoc();
  reader.setPeerId(3n);
  const opened = durableProjectPersistence(identity, indexedDB_).open(reader, quiet);
  await opened.hydration;
  assert.equal(opened.hydrationFacts().discarded, false);
  assert.equal(opened.hydrationFacts().pendingPeers, 0);
  assert.equal(reader.getText("t").toString(), writer.getText("t").toString());
  opened.close();
}

for (const unreadableScope of [null, "primary", "suggester"]) {
  test(`promotion retains independent offline scopes when ${unreadableScope ?? "neither"} is unreadable`, async () => {
    const corruptPrimary = unreadableScope === "primary";
    const corruptSuggestion = unreadableScope === "suggester";
    const indexedDB_ = fakeIndexedDB();
    const server = "https://example.test";
    const documentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const primary = projectIdentity({ server, documentId });
    const suggester = projectIdentity({ server, documentId, access: "suggester" });
    const base = new LoroDoc();
    base.setPeerId(1n);
    base.getText("t").insert(0, "server");
    base.commit();

    const proposal = base.fork();
    proposal.setPeerId(2n);
    proposal.getText("t").insert(6, " + suggestion");
    proposal.commit();
    const proposalSnapshot = corruptSuggestion ? Uint8Array.of(1, 2, 3) : proposal.export({ mode: "snapshot" });

    const local = base.fork();
    local.setPeerId(3n);
    local.getText("t").insert(6, " missing");
    local.commit();
    const missing = local.oplogVersion();
    local.getText("t").insert(14, " editor work");
    local.commit();
    const editorDelta = local.export({ mode: "update", from: missing });
    const editorSnapshot = corruptPrimary ? Uint8Array.of(1, 2, 3)
      : corruptSuggestion ? base.export({ mode: "snapshot" }) : editorDelta;

    const database = await openFake(indexedDB_);
    const seed = database.transaction(["states"], "readwrite");
    const seeded = new Promise(resolve => { seed.oncomplete = resolve; });
    seed.objectStore("states").put({ version: 3, snapshot: editorSnapshot }, projectIdentityKey(primary));
    seed.objectStore("states").put({ version: 3, snapshot: proposalSnapshot }, projectIdentityKey(suggester));
    await seeded;

    const encode = bytes => btoa(String.fromCharCode(...bytes));
    const reports = [];
    let handle;
    const session = createProjectSession({
      send() {},
      onState: state => reports.push(state),
      presenceId: () => "promoted-offline-scope",
      persistence: {
        open(doc, events) {
          handle = durableProjectPersistence(primary, indexedDB_, null, suggester).open(doc, events);
          return handle;
        },
      },
    });
    try {
      const vector = encode(base.oplogVersion().encode());
      await session.start({
        protocol: "librepaper.room.v3", base: encode(base.export({ mode: "snapshot" })),
        vector, durableVector: vector, updates: [],
      });
      assert.equal(session.joined, true);
      assert.equal(handle.hydrationFacts().failed, corruptPrimary);
      const hydration = handle.hydrationFacts();
      assert.equal(Boolean(hydration.secondaryError), corruptSuggestion);
      assert.equal(reports.at(-1).secondaryError, hydration.secondaryError);
      assert.equal(reports.at(-1).unresolvedCache, true);
      if (corruptSuggestion) {
        assert.equal(session.doc.getText("t").toString(), "server");
        assert.equal(reports.at(-1).pending, 0);
        assert.equal(reports.at(-1).serverDurable, false);
        session.doc.getText("t").insert(6, " + fresh editor work");
        session.doc.commit();
      } else {
        assert.equal(session.doc.getText("t").toString(), "server + suggestion");
        if (corruptPrimary) {
          assert.equal(handle.hydrationFacts().deferredPieces, 0);
          assert.equal(session.joinTrace().deferredReplayed, "applied");
          assert.equal(reports.at(-1).pending, 1, "the server has not durably covered the recovered suggestion");
        } else {
          assert.equal(handle.hydrationFacts().deferredPieces, 1);
          assert.deepEqual(handle.deferredScopes()[0].pieces, [editorDelta]);
          assert.equal(session.joinTrace().deferredReplayed, "pending");
        }
      }
      if (corruptPrimary) await assert.rejects(session.persist());
      else await session.persist();
      session.durable(encode(session.doc.oplogVersion().encode()));
      assert.equal(reports.at(-1).pending, 0);
      assert.equal(reports.at(-1).serverDurable, false);
      if (!corruptPrimary) {
        assert.equal(reports.at(-1).local, true, "the primary cache still saves live work");
        assert.equal(reports.at(-1).localError, "");
      }
      assert.equal(reports.at(-1).secondaryError, hydration.secondaryError);
      assert.equal(reports.at(-1).unresolvedCache, true);

      const stored = database.transaction(["states", "updates"], "readonly");
      const editor = stored.objectStore("states").get(projectIdentityKey(primary));
      const savedProposal = stored.objectStore("states").get(projectIdentityKey(suggester));
      const rows = stored.objectStore("updates").index("project").getAll(projectIdentityKey(primary));
      await new Promise(resolve => { stored.oncomplete = resolve; });
      assert.deepEqual(editor.result.snapshot, editorSnapshot);
      assert.deepEqual(savedProposal.result.snapshot, proposalSnapshot);
      if (corruptPrimary) assert.equal(rows.result.length, 0, "the unreadable primary stays read-only");
      else assert.ok(rows.result.length > 0, "primary writes still persist");
    } finally {
      session.leave();
    }
  });
}
