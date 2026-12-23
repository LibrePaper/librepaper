import { test } from "node:test";
import { EphemeralStore, LoroDoc, VersionVector } from "loro-crdt";
import assert from "node:assert/strict";
import { createProjectSession, uniquePresences } from "../../src/lib/project-session.js";
import { assertSameProject, projectIdentity, sameProject } from "../../src/lib/project-identity.js";
import { createEditHistory } from "../../src/lib/edit-history.js";

const encode = (bytes) => btoa(String.fromCharCode(...bytes));
const decode = encoded => Uint8Array.from(atob(encoded), char => char.charCodeAt(0));

// The text of the first file by path, which is the only file in most fixtures.
function bodyOf(session) {
  const file = session.list().find((entry) => entry.kind === "text");
  return file ? session.textOf(file.id).toString() : "";
}

const states = [];
let persistenceEvents;
let closed = false;
const sent = [];
const session = createProjectSession({
  send: (message) => sent.push(message),
  onState: (state) => states.push(state),
  presenceId: () => "test-presence",
  persistence: {
    open(_doc, events) {
      persistenceEvents = events;
      return { close: () => { closed = true; } };
    },
  },
});

try {
  assert.equal(states.at(-1).local, false);
  persistenceEvents.hydrated();
  assert.equal(states.at(-1).local, true);
  persistenceEvents.writing(2);
  assert.equal(states.at(-1).localPending, 2);
  persistenceEvents.persisted();
  assert.equal(states.at(-1).localPending, 0);

  session.addText("paper.md", "offline");
  assert.equal(states.at(-1).pending, 1);
  assert.equal(sent.at(-1).type, "doc-update");
  // §6.3: acknowledgement is transport bookkeeping. It cannot claim that
  // the server's buffered work is durable.
  session.acknowledge(sent.at(-1).seq);
  assert.equal(states.at(-1).pending, 1);
  assert.equal(states.at(-1).serverDurable, false);
  session.durable(encode(session.doc.oplogVersion().encode()));
  assert.equal(states.at(-1).pending, 0);

  persistenceEvents.failed(new Error("quota full"));
  assert.equal(states.at(-1).localError, "quota full");
  assert.equal(states.at(-1).serverDurable, true);
  assert.equal(states.at(-1).local, false);
} finally {
  session.leave();
}
assert.equal(closed, true);

// Replacing a file changes its contents in place, preserving the stable text
// id and normalizing line endings. The replacement is one undoable edit.
{
  const replacement = createProjectSession({ send: () => {}, onState: () => {} });
  const id = replacement.addText("paper.md", "before\n");
  const history = createEditHistory(replacement.doc);
  try {
    replacement.anchors.load(id);
    replacement.replaceText(id, "after\r\nsecond\rline");
    assert.equal(replacement.list().find((file) => file.path === "paper.md").id, id);
    assert.equal(replacement.textOf(id).toString(), "after\nsecond\nline");
    assert.equal(replacement.anchors.get(id).text, "after\nsecond\nline", "replacement refreshes the anchor source cache");
    assert.equal(history.undo(), true);
    assert.equal(replacement.textOf(id).toString(), "before\n");
  } finally {
    history.destroy();
    replacement.leave();
  }
}

const first = projectIdentity({ server: "https://paper.example/path", slug: "paper", createdAt: "one" });
const same = projectIdentity({ server: "https://paper.example", slug: "paper", createdAt: "one" });
const recreated = projectIdentity({ server: "https://paper.example", slug: "paper", createdAt: "two" });
assert.equal(sameProject(first, same), true);
assert.throws(() => assertSameProject(first, recreated), { code: "project-identity-changed" });

// What counts as a change to the directory. The file list moves with four
// maps -- the texts, their paths, the figures and the metadata -- and only the
// session knows which containers those are. A reader that decided for itself,
// by watching the texts alone, drew every rename and every move as no change
// at all: the name moved in `paths`, the list was never told, and the file
// kept its old name on screen until the page was reloaded.
{
  const rules = { extensions: [".md"], text_extensions: [".md"], asset_extensions: [], derived_extensions: [],
    max_path: 200, max_files: 200, log_quota_bytes: 1000000, storage: { per_owner: 1000000 } };
  const directory = createProjectSession({ send: () => {}, onState: () => {} });
  try {
    const main = directory.addText("paper.md", "hello");
    directory.doc.commit();
    await new Promise((resume) => setTimeout(resume, 20));
    const batches = [];
    const stop = directory.onFiles((events) => batches.push(directory.directoryChanged(events)));

    directory.relocate([{ id: main, kind: "text", path: "paper.md" }], "renamed.md", rules, true);
    await new Promise((resume) => setTimeout(resume, 20));
    assert.deepEqual(directory.list().map((file) => file.path), ["renamed.md"]);
    assert.equal(batches.at(-1), true, "a rename is a change to the directory");

    directory.addFolder("chapters", rules);
    await new Promise((resume) => setTimeout(resume, 20));
    assert.equal(batches.at(-1), true, "a new folder is a change to the directory");

    const seen = batches.length;
    directory.textOf(main).insert(5, " there");
    directory.doc.commit();
    await new Promise((resume) => setTimeout(resume, 20));
    assert.equal(batches.length, seen + 1, "typing still reaches the watcher, for the preview");
    assert.equal(batches.at(-1), false, "but typing inside a file is not a change to the directory");
    stop();
  } finally {
    directory.leave();
  }
}

// `librepaper.room.v3`: join and gap handling (§6.2, §5 step 4, §14.2). A
// base64 helper matching the wire encoding `project-session.js` uses
// internally, since that function is not exported.
// A protocol string other than the one this client speaks is refused before
// any update is accepted (§6.1): there is no compatibility path to fall
// back to.
{
  const refused = createProjectSession({ send: () => {}, onState: () => {} });
  try {
    await assert.rejects(
      () => refused.start({ protocol: "librepaper.room.v2", vector: "", updates: [] }),
      /requires a newer LibrePaper version/,
    );
    await assert.rejects(
      () => refused.rows({ protocol: "librepaper.room.v2", vector: "", updates: [] }),
      /requires a newer LibrePaper version/,
    );
  } finally {
    refused.leave();
  }
}

// A stand-in for the server's log: one document with a base commit and two
// rows after it, so the three join shapes 6.2 describes can each be handed
// only the part of that history their scenario says they are missing.
function sourceLog() {
  const source = createProjectSession({ send: () => {}, onState: () => {} });
  const main = source.addText("paper.md", "hello");
  source.doc.commit();
  const base = source.doc.export({ mode: "update" });
  const afterBase = source.doc.oplogVersion();

  source.textOf(main).insert(5, " there");
  source.doc.commit();
  const afterRow1 = source.doc.oplogVersion();
  const row1 = source.doc.export({ mode: "update", from: afterBase });

  source.textOf(main).insert(11, " world");
  source.doc.commit();
  const head = source.doc.oplogVersion();
  const row2 = source.doc.export({ mode: "update", from: afterRow1 });

  const text = "hello there world";
  assert.equal(bodyOf(source), text, "the fixture reads back what it was built to hold");
  source.leave();
  return { base, row1, row2, head, text };
}

// Reader source availability follows a complete local graph, not socket
// connectivity or a partial server base. Hydration must finish successfully
// and must not leave recovery pieces unresolved before it qualifies.
{
  const { base, row1, row2, head } = sourceLog();
  const empty = createProjectSession({ send: () => {}, onState: () => {} });
  try {
    assert.equal(empty.usable, false, "an empty session has no source to edit");
    await empty.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    assert.equal(empty.usable, true, "a completed empty room can accept its first file");
  } finally {
    empty.leave();
  }

  const partial = createProjectSession({ send: () => {}, onState: () => {} });
  try {
    await partial.start({ protocol: "librepaper.room.v3", vector: encode(head.encode()), base: encode(base), updates: [] });
    assert.equal(partial.joined, false);
    assert.equal(partial.usable, false, "a base that falls short of the advertised head is not yet usable");
    await partial.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
    assert.equal(partial.joined, true);
    assert.equal(partial.usable, true, "the complete server graph makes source usable");
    partial.disconnected();
    assert.equal(partial.joined, false);
    assert.equal(partial.usable, true, "a successful source remains usable after disconnect");
  } finally {
    partial.leave();
  }

  const hydrated = createProjectSession({
    send: () => {}, onState: () => {},
    persistence: { open(doc, events) {
      doc.import(base);
      events.hydrated();
      return { hydration: Promise.resolve(), hydrationFacts: () => ({ deferredPieces: 0 }), close() {} };
    } },
  });
  try {
    assert.equal(hydrated.joined, false, "stored data can load before any room join");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(hydrated.usable, true, "successfully hydrated stored text is usable before join");
  } finally {
    hydrated.leave();
  }

  const unresolved = createProjectSession({
    send: () => {}, onState: () => {},
    persistence: { open(doc, events) {
      doc.import(base);
      events.hydrated();
      return { hydration: Promise.resolve(), hydrationFacts: () => ({ deferredPieces: 1 }), close() {} };
    } },
  });
  try {
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(unresolved.usable, false, "hydration with unresolved recovery pieces is not usable");
  } finally {
    unresolved.leave();
  }

  const failed = createProjectSession({
    send: () => {}, onState: () => {},
    persistence: { open(doc, events) {
      doc.import(base);
      events.hydrated();
      return { hydration: Promise.reject(new Error("storage read failed")), hydrationFacts: () => ({ deferredPieces: 0 }), close() {} };
    } },
  });
  try {
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(failed.usable, false, "a failed hydration never makes stored bytes available");
  } finally {
    failed.leave();
  }
}

// Join from an empty vector (§6.2 step 5): the base arrives inline on
// `doc-state` and the rows that came after it arrive on the `doc-rows` that
// follows. Both advertise the full server vector, so the base frame cannot
// complete the join while those advertised operations are still missing.
{
  const { base, row1, row2, head, text } = sourceLog();
  const sentA = [];
  const joiner = createProjectSession({ send: (message) => sentA.push(message), onState: () => {}, presenceId: () => "join-empty" });
  try {
    const baseFrame = { protocol: "librepaper.room.v3", vector: encode(head.encode()), base: encode(base), updates: [] };
    assert.equal(await joiner.receiveJoin("doc-state", baseFrame), false);
    assert.equal(joiner.joined, false, "base-only doc-state does not complete the advertised full join vector");
    assert.equal(sentA.filter((message) => message.type === "doc-update").length, 0,
      "catch-up waits until the advertised rows have arrived");
    const rowFrame = { protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] };
    assert.equal(await joiner.receiveJoin("doc-rows", rowFrame), true);
    assert.equal(bodyOf(joiner), text, "importing the base and then both rows reproduces the source's text");
    assert.equal(joiner.joined, true);
    assert.equal(sentA.filter((message) => message.type === "doc-update").length, 1,
      "the complete join sends one catch-up after the advertised rows are present");
  } finally {
    joiner.leave();
  }
}

// A base-only state can advertise a coauthor replacement that overlaps a
// local edit. Until that row arrives the join stays incomplete, so Reader
// cannot act on a partial source graph.
{
  const source = createProjectSession({ send: () => {}, onState: () => {} });
  const coauthor = createProjectSession({ send: () => {}, onState: () => {} });
  const sent = [];
  const reports = [];
  const joiner = createProjectSession({
    send: (message) => sent.push(message),
    onState: (state) => reports.push(state),
    presenceId: () => "overlapping-base-join",
  });
  try {
    const file = source.addText("paper.md", "alpha beta");
    source.doc.commit();
    const base = source.doc.export({ mode: "update" });

    coauthor.doc.import(base);
    const fromBase = coauthor.doc.oplogVersion();
    coauthor.textOf(file).delete(0, 5);
    coauthor.textOf(file).insert(0, "remote");
    coauthor.doc.commit();
    const row = coauthor.doc.export({ mode: "update", from: fromBase });
    const advertised = coauthor.doc.oplogVersion();

    joiner.doc.import(base);
    joiner.textOf(file).delete(0, 5);
    joiner.textOf(file).insert(0, "local");
    joiner.doc.commit();
    assert.equal(joiner.doc.oplogVersion().compare(advertised), undefined,
      "the local edit and advertised coauthor replacement are concurrent before rows arrive");
    sent.length = 0;

    await joiner.start({
      protocol: "librepaper.room.v3", vector: encode(advertised.encode()), base: encode(base), updates: [],
    });
    assert.equal(joiner.joined, false, "the base frame cannot claim the missing overlapping coauthor row");
    assert.equal(reports.at(-1).joined, false, "the Reader is told that source hydration is still incomplete");
    assert.equal(sent.filter((message) => message.type === "doc-update").length, 0,
      "catch-up waits for the missing source row");

    await joiner.rows({
      protocol: "librepaper.room.v3", vector: encode(advertised.encode()), updates: [encode(row)],
    });
    assert.equal(joiner.doc.oplogVersion().compare(advertised), 1,
      "the hydrated graph now covers the advertised server head and retains the local edit");
    assert.equal(joiner.joined, true);
    assert.equal(reports.at(-1).joined, true, "the Reader is notified after the missing row is imported");
    assert.equal(sent.filter((message) => message.type === "doc-update").length, 1,
      "the local edit is offered once the complete graph is available");
  } finally {
    joiner.leave();
    coauthor.leave();
    source.leave();
  }
}

// Join from a vector covering the base only (§6.2 step 4): the base was
// already local -- from a prior session's persistence, say -- so the server
// never sends `doc-state` at all, only `doc-rows` for what that vector does
// not cover.
{
  const { base, row1, row2, head, text } = sourceLog();
  const sentB = [];
  const joiner = createProjectSession({ send: (message) => sentB.push(message), onState: () => {}, presenceId: () => "join-base-only" });
  try {
    joiner.doc.import(base);
    assert.equal(joiner.joined, false);
    await joiner.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
    assert.equal(bodyOf(joiner), text, "the rows close the gap between the local base and the head");
    assert.equal(joiner.joined, true);
  } finally {
    joiner.leave();
  }
}

// Join from a vector missing one row (§6.2 step 4 again, the narrower case):
// over-sending the row the client already had is harmless because Loro
// discards operations it already holds, so `doc-rows` naming both rows still
// converges correctly even though only the second one was actually missing.
{
  const { base, row1, row2, head, text } = sourceLog();
  const sentC = [];
  const joiner = createProjectSession({ send: (message) => sentC.push(message), onState: () => {}, presenceId: () => "join-one-row" });
  try {
    joiner.doc.import(base);
    joiner.doc.import(row1);
    await joiner.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
    assert.equal(bodyOf(joiner), text, "re-importing the row already held costs nothing and the missing one lands");
    assert.equal(joiner.joined, true);
  } finally {
    joiner.leave();
  }
}

// Browser join processing is serialized: await local hydration ... before
// completing doc-rows catch-up. A join can be answered by `doc-rows` alone,
// with no preceding `doc-state`, so `rows` cannot assume `start` already awaited
// hydration -- it has to await it itself. This reproduces a browser that
// still has an offline edit sitting in IndexedDB, not yet imported into
// `doc`, when `doc-rows` arrives: against the unfixed code (`rows` exporting
// synchronously, before hydration lands) the catch-up export is sent before
// `doc.import` for the offline edit ever runs, and that edit never reaches
// the server -- exactly the silent data loss the outbox exists to prevent.
{
  const { base, row1, row2, head } = sourceLog();

  // An edit this browser made, offline, in an earlier session -- durable in
  // IndexedDB but not yet folded into `doc`. Built from a second document
  // instance so it carries its own peer id, the same as a real hydration
  // import would.
  const offlineSource = createProjectSession({ send: () => {}, onState: () => {} });
  offlineSource.doc.import(base);
  const fromBase = offlineSource.doc.oplogVersion();
  const offlinePath = offlineSource.list()[0].path;
  offlineSource.textOf(offlineSource.list()[0].id).insert(5, " OFFLINE");
  offlineSource.doc.commit();
  const offlineEdit = offlineSource.doc.export({ mode: "update", from: fromBase });
  offlineSource.leave();

  const decode = (encoded) => Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));

  let hydrationRan = false;
  const hydrationGate = {};
  hydrationGate.promise = new Promise((resolve) => { hydrationGate.resolve = resolve; });
  const persistence = {
    open(doc) {
      return {
        // The real persister's `hydration` promise only resolves once its
        // IndexedDB reads are imported; this stands in for exactly that
        // ordering without touching IndexedDB.
        hydration: hydrationGate.promise.then(() => {
          doc.import(offlineEdit);
          hydrationRan = true;
        }),
        close() {},
      };
    },
  };

  const sentF = [];
  const joiner = createProjectSession({
    send: (message) => sentF.push(message),
    onState: () => {},
    presenceId: () => "join-hydration-race",
    persistence,
  });
  try {
    // This browser already had the base from a prior session -- otherwise
    // the server would answer with `doc-state`, not a bare `doc-rows` -- so
    // only the two rows are missing.
    joiner.doc.import(base);

    const rowsPromise = joiner.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
    assert.equal(hydrationRan, false, "hydration has not resolved yet");
    assert.equal(sentF.filter((message) => message.type === "doc-update").length, 0,
      "no catch-up is sent while hydration is still in flight");

    // A local edit can happen while the join is waiting for IndexedDB. It is
    // sent immediately and must still be part of the later catch-up target.
    joiner.addText("during.md", "DURING");
    assert.equal(sentF.filter((message) => message.type === "doc-update").length, 1,
      "an edit during hydration is retained and sent");

    hydrationGate.resolve();
    await rowsPromise;

    assert.equal(hydrationRan, true, "rows waited for hydration before finishing the join");
    assert.equal(joiner.joined, true);
    const sent = sentF.filter((message) => message.type === "doc-update");
    assert.equal(sent.length, 2, "the edit during hydration and the later catch-up are both sent");

    // Replay what the server would have received against a copy of its own
    // log: the offline edit must be in there, not just the two rows.
    const verify = createProjectSession({ send: () => {}, onState: () => {} });
    verify.doc.import(base);
    verify.doc.import(row1);
    verify.doc.import(row2);
    for (const frame of sent) verify.doc.import(decode(frame.update));
    assert.ok(verify.textOf(verify.idOf(offlinePath)).toString().includes("OFFLINE"),
      "the catch-up export carries the offline edit hydration imported, not a snapshot taken before it landed");
    assert.ok(verify.list().some((file) => file.path === "during.md"),
      "the edit made while hydration was in flight reaches the catch-up");
    verify.leave();
  } finally {
    joiner.leave();
  }
}

// The same ordering hole, for a join whose base arrives by reference
// (§6.2 step 5): `doc-state` names the base and `doc-rows` follows as a
// second frame. `start` is still awaiting the referenced fetch when that
// second frame is handled, so `rows` must not import or catch up ahead of
// it -- `joinGate` is what lines the two up.
{
  const { base, row1, row2, head, text } = sourceLog();
  const referenceGate = {};
  referenceGate.promise = new Promise((resolve) => { referenceGate.resolve = resolve; });
  const order = [];

  const sentG = [];
  const joiner = createProjectSession({
    send: (message) => sentG.push(message),
    onState: () => {},
    presenceId: () => "join-ref-race",
    fetchReference: async (ref) => {
      order.push(`fetch:${ref}`);
      await referenceGate.promise;
      order.push("fetch-resolved");
      return base;
    },
  });
  try {
    const digest = await (async () => {
      // Matches `sha256Hex` in project-session.js closely enough for a test
      // digest: the server's actual digest algorithm is exercised elsewhere,
      // this only needs `start` to accept the fetched bytes.
      const hashed = await crypto.subtle.digest("SHA-256", base);
      return [...new Uint8Array(hashed)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    })();

    const startPromise = joiner.start({
      protocol: "librepaper.room.v3",
      vector: encode(head.encode()),
      ref: "https://example.test/base",
      digest,
      updates: [],
    });
    const rowsPromise = joiner.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });

    // Checked before anything has had a chance to run past its first await:
    // unfixed code ran `rows` fully synchronously (no `joinGate` to queue
    // behind), so it would already have imported the rows and sent a
    // catch-up by this point, ahead of the base those rows build on.
    assert.equal(sentG.filter((message) => message.type === "doc-update").length, 0,
      "neither join step has sent anything while the referenced base is still downloading");
    assert.equal(bodyOf(joiner), "", "rows has not imported ahead of the base it depends on");

    // Let both steps run as far as they can without the fetch: `start`
    // reaches `fetchReference` and suspends there; `rows`, if it is correctly
    // queued behind `start`, has not started at all. A macrotask flushes
    // every pending microtask first, so this does not depend on knowing how
    // many `.then` hops `joinGate` adds.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(order, ["fetch:https://example.test/base"],
      "rows made no progress while start's referenced-base fetch was still in flight");
    assert.equal(sentG.filter((message) => message.type === "doc-update").length, 0);

    referenceGate.resolve();
    await startPromise;
    await rowsPromise;

    assert.deepEqual(order, ["fetch:https://example.test/base", "fetch-resolved"]);
    assert.equal(bodyOf(joiner), text, "the base landed before the rows that build on it were imported");
    assert.equal(joiner.joined, true);
  } finally {
    joiner.leave();
  }
}

// `doc-gap` (§5 step 4): the server refused a batch because its start vector
// was not covered and dropped it rather than queueing it, so the client's
// answer is an export from the vector the server actually holds.
{
  const sent = [];
  const editor = createProjectSession({ send: (message) => sent.push(message), onState: () => {}, presenceId: () => "gap-editor" });
  const receiver = createProjectSession({ send: () => {}, onState: () => {}, mayEdit: false, presenceId: () => "gap-receiver" });
  try {
    const file = editor.addText("a.md", "first");
    receiver.apply(sent.find((message) => message.type === "doc-update").update);
    assert.equal(bodyOf(receiver), "first");
    const serverVersion = receiver.doc.oplogVersion();
    for (const word of [" second", " third"]) {
      const body = editor.textOf(file);
      body.insert(body.length, word);
      editor.doc.commit();
    }

    sent.length = 0;
    editor.gap(encode(serverVersion.encode()));
    assert.equal(sent.length, 1, "one export recovers both missing edits");
    const [recovery] = sent;
    assert.equal(recovery.type, "doc-update");
    assert.equal(recovery.update, encode(editor.doc.export({ mode: "update", from: serverVersion })));
    receiver.apply(recovery.update);
    assert.equal(bodyOf(receiver), "first second third");

    sent.length = 0;
    editor.gap(encode(receiver.doc.oplogVersion().encode()));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].update, encode(editor.doc.export({ mode: "update", from: receiver.doc.oplogVersion() })),
      "a caught-up server receives an empty delta");
  } finally {
    editor.leave();
    receiver.leave();
  }
}

// Acknowledgement clears a contiguous prefix of the unacknowledged map and
// nothing more (§6.3). It does not affect save pending, which follows durable
// coverage rather than the number of transport batches.
{
  const statesE = [];
  const sentE = [];
  const editor = createProjectSession({ send: (message) => sentE.push(message), onState: (state) => statesE.push(state), presenceId: () => "ack-editor" });
  try {
    editor.addText("one.md", "1");
    editor.addText("two.md", "2");
    editor.addText("three.md", "3");
    assert.equal(statesE.at(-1).pending, 1, "pending is save coverage, not a batch count");
    const [first, second, third] = sentE.filter((message) => message.type === "doc-update").map((message) => message.seq);

    editor.acknowledge(second);
    assert.equal(statesE.at(-1).pending, 1, "acking the second send clears the first two, which came before it");

    editor.acknowledge(second);
    assert.equal(statesE.at(-1).pending, 1, "acking the same boundary again changes nothing");

    editor.acknowledge(third);
    assert.equal(statesE.at(-1).pending, 1, "acking the last send still does not prove durability");
    editor.durable(encode(editor.doc.oplogVersion().encode()));
    assert.equal(statesE.at(-1).pending, 0, "durable coverage clears the save pending state");
    void first;
  } finally {
    editor.leave();
  }
}

// A reconnect can catch up from the server head while the server still has a
// buffered row. The empty catch-up acknowledgement retires transport state,
// but only a later durable vector may clear save pending.
{
  const states = [];
  const sent = [];
  const editor = createProjectSession({ send: (message) => sent.push(message), onState: (state) => states.push(state), presenceId: () => "durable-reconnect" });
  try {
    editor.addText("buffered.md", "buffered");
    const head = encode(editor.doc.oplogVersion().encode());
    assert.equal(states.at(-1).pending, 1);

    editor.disconnected();
    await editor.start({ protocol: "librepaper.room.v3", vector: head, durableVector: "", updates: [] });
    const catchup = sent.filter((message) => message.type === "doc-update").at(-1);
    editor.acknowledge(catchup.seq);
    assert.equal(states.at(-1).pending, 1, "an empty catch-up ack does not claim buffered work is durable");

    editor.durable(head);
    assert.equal(states.at(-1).pending, 0, "durable coverage clears the pending save");
  } finally {
    editor.leave();
  }
}

// The server accepted the first edit before the acknowledgement was lost.
// The next edit never reached it. One catch-up must carry only the missing
// work, and the save stays pending until the new head is durable.
{
  const states = [];
  const sent = [];
  const editor = createProjectSession({ send: (message) => sent.push(message), onState: (state) => states.push(state), presenceId: () => "durable-reconnect" });
  const receiver = createProjectSession({ send: () => {}, onState: () => {}, mayEdit: false, presenceId: () => "reconnect-receiver" });
  try {
    await editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    const file = editor.addText("buffered.md", "buffered");
    receiver.apply(sent.filter((message) => message.type === "doc-update").at(-1).update);
    const buffered = receiver.doc.oplogVersion();
    const head = encode(buffered.encode());
    assert.equal(bodyOf(receiver), "buffered");

    editor.textOf(file).insert("buffered".length, " and missing");
    editor.doc.commit();
    editor.disconnected();
    sent.length = 0;
    await editor.start({ protocol: "librepaper.room.v3", vector: head, durableVector: "", updates: [] });
    const catchups = sent.filter((message) => message.type === "doc-update");
    assert.equal(catchups.length, 1, "the reconnect sent one catch-up");
    const [catchup] = catchups;
    assert.equal(catchup.update, encode(editor.doc.export({ mode: "update", from: buffered })));
    receiver.apply(catchup.update);
    assert.equal(bodyOf(receiver), "buffered and missing");

    const receivedHead = receiver.doc.oplogVersion();
    receiver.apply(catchup.update);
    assert.equal(receiver.doc.oplogVersion().compare(receivedHead), 0, "duplicate delivery leaves the receiver vector intact");
    assert.equal(bodyOf(receiver), "buffered and missing", "duplicate delivery does not duplicate text");

    editor.acknowledge(catchup.seq);
    editor.durable(head);
    assert.equal(states.at(-1).pending, 1, "the acknowledgement and older durable head leave the new work pending");
    assert.equal(states.at(-1).serverDurable, false);

    editor.durable(encode(receiver.doc.oplogVersion().encode()));
    assert.equal(states.at(-1).pending, 0, "durable coverage clears the pending save");
  } finally {
    editor.leave();
    receiver.leave();
  }
}

// A peer's later typing is not this browser's save target. Coverage of the
// earlier local vector is sufficient even while that later work is buffered.
{
  const states = [];
  const editor = createProjectSession({ send: () => {}, onState: (state) => states.push(state), presenceId: () => "target-editor" });
  const peer = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "target-peer" });
  try {
    editor.addText("mine.md", "mine");
    const localTarget = encode(editor.doc.oplogVersion().encode());
    peer.addText("theirs.md", "theirs");
    editor.apply(encode(peer.doc.export({ mode: "update" })));
    const liveVector = encode(editor.doc.oplogVersion().encode());
    assert.notEqual(liveVector, localTarget, "the peer edit advanced the live document vector");

    editor.durable(localTarget);
    assert.equal(states.at(-1).pending, 0, "the local target remains coverable after a peer types later");
  } finally {
    editor.leave();
    peer.leave();
  }
}

// A reload whose local document is restored during hydration is conservatively
// pending until the server explicitly reports coverage for that restored
// vector. A normal join head or catch-up acknowledgement is not enough.
{
  const local = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "hydrated-source" });
  const restoredId = local.addText("restored.md", "restored");
  const saved = local.doc.export({ mode: "update" });
  const savedVector = encode(local.doc.oplogVersion().encode());
  local.leave();
  const remote = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "hydrated-peer" });
  const remoteId = remote.addText("peer.md", "peer");
  const remoteUpdate = encode(remote.doc.export({ mode: "update" }));

  const states = [];
  const reloaded = createProjectSession({
    send: () => {},
    onState: (state) => states.push(state),
    presenceId: () => "hydrated-reload",
    persistence: {
      open(doc, events) {
        return {
          hydration: Promise.resolve().then(() => {
            doc.import(saved);
            events.hydrated();
          }),
          close() {},
        };
      },
    },
  });
  try {
    // This arrives before local hydration finishes. It must wait until the
    // join's own state is imported, and it must not become the local target.
    reloaded.apply(remoteUpdate);
    await reloaded.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    assert.equal(reloaded.textOf(restoredId).toString(), "restored");
    assert.equal(reloaded.textOf(remoteId).toString(), "peer", "the early relay is imported after hydration");
    assert.equal(states.at(-1).pending, 1, "restored local work waits for durable coverage");
    reloaded.acknowledge(999);
    assert.equal(states.at(-1).pending, 1);
    reloaded.durable(savedVector);
    assert.equal(states.at(-1).pending, 0);
  } finally {
    reloaded.leave();
    remote.leave();
  }
}

// Coverage delivered while a join is importing must not be regressed by the
// older durableVector carried on that join's frame.
{
  const states = [];
  const hydrationGate = {};
  hydrationGate.promise = new Promise((resolve) => { hydrationGate.resolve = resolve; });
  const editor = createProjectSession({
    send: () => {},
    onState: (state) => states.push(state),
    presenceId: () => "coverage-race",
    persistence: { open() { return { hydration: hydrationGate.promise, close() {} }; } },
  });
  try {
    editor.addText("old.md", "old");
    const older = encode(editor.doc.oplogVersion().encode());
    editor.addText("race.md", "race");
    const newer = encode(editor.doc.oplogVersion().encode());
    const joining = editor.start({ protocol: "librepaper.room.v3", vector: newer, durableVector: older, updates: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    editor.durable(newer);
    assert.equal(states.at(-1).pending, 0);
    hydrationGate.resolve();
    await joining;
    assert.equal(states.at(-1).pending, 0, "an old join durableVector cannot regress newer coverage");
  } finally {
    editor.leave();
  }
}


// ---------------------------------------------------------------------------
// Join work outliving the connection it was scheduled on.
//
// A join is several awaits long: local hydration, a base fetched over HTTP,
// the digest that binds it. None of them stops the socket from dropping or
// the tab from closing underneath. Each of the checks below suspends the join
// at one of those awaits, ends the connection, and then releases the await
// with a perfectly valid answer -- which is the case that used to revive a
// session that had already been given up.
// ---------------------------------------------------------------------------

const digestOf = async (bytes) => {
  const hashed = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hashed)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const gate = () => {
  const held = {};
  held.promise = new Promise((resolve, reject) => { held.resolve = resolve; held.reject = reject; });
  return held;
};

// `leave()` while the referenced base is downloading. Releasing the fetch with
// the right bytes and the right digest must not join, report or send.
{
  const { base, head } = sourceLog();
  const held = gate();
  const sentL = [];
  const statesL = [];
  const joiner = createProjectSession({
    send: (message) => sentL.push(message),
    onState: (state) => statesL.push(state),
    presenceId: () => "leave-during-fetch",
    fetchReference: async () => { await held.promise; return base; },
  });
  const digest = await digestOf(base);
  const startPromise = joiner.start({
    protocol: "librepaper.room.v3", vector: encode(head.encode()),
    ref: "https://example.test/base", digest, updates: [],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  joiner.leave();
  const reportsAtLeave = statesL.length;
  held.resolve();
  await startPromise;

  assert.equal(joiner.joined, false, "a session that was left does not come back joined");
  assert.equal(bodyOf(joiner), "", "the referenced base is not imported into a document nobody holds");
  assert.equal(statesL.length, reportsAtLeave, "a left session reports no state");
  assert.equal(sentL.filter((message) => message.type === "doc-update").length, 0,
    "a left session sends no catch-up");
  assert.equal(sentL.filter((message) => message.type === "doc-presence").length, 0,
    "a left session announces no presence");
}

// The same, for `disconnected()`: the socket went, so the answer is for a
// server this browser is no longer talking to.
{
  const { base, head } = sourceLog();
  const held = gate();
  const sentD = [];
  const joiner = createProjectSession({
    send: (message) => sentD.push(message),
    onState: () => {},
    presenceId: () => "disconnect-during-fetch",
    fetchReference: async () => { await held.promise; return base; },
  });
  try {
    const digest = await digestOf(base);
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest, updates: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    joiner.disconnected();
    held.resolve();
    await startPromise;

    assert.equal(joiner.joined, false, "a dropped socket's join does not revive itself");
    assert.equal(bodyOf(joiner), "", "the obsolete base is not imported");
    assert.equal(sentD.filter((message) => message.type === "doc-update").length, 0);
    assert.equal(sentD.filter((message) => message.type === "doc-presence").length, 0,
      "presence is not announced on a socket that has gone");
  } finally {
    joiner.leave();
  }
}

// A fresh join must not wait on the abandoned one. The first fetch is never
// released at all: the reconnect that replaces it has to complete anyway.
{
  const { base, row1, row2, head, text } = sourceLog();
  const never = gate();
  const sentF = [];
  let fetches = 0;
  const joiner = createProjectSession({
    send: (message) => sentF.push(message),
    onState: () => {},
    presenceId: () => "fresh-join-after-cancel",
    fetchReference: async () => { fetches += 1; await never.promise; return base; },
  });
  try {
    const digest = await digestOf(base);
    const abandoned = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest, updates: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetches, 1);

    joiner.disconnected();
    // The new socket sends the base inline. Its rows follow as a second frame
    // and must still be ordered behind it.
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      base: encode(base), updates: [],
    });
    const rowsPromise = joiner.rows({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      updates: [encode(row1), encode(row2)],
    });
    await startPromise;
    await rowsPromise;

    assert.equal(joiner.joined, true, "the reconnect joined without waiting for the abandoned fetch");
    assert.equal(bodyOf(joiner), text, "the rows landed on the base they build on, in order");
    assert.equal(fetches, 1, "the abandoned fetch was not retried, and is still in flight");
    // Abandoning it now must not disturb the join that replaced it.
    never.resolve();
    await abandoned;
    assert.equal(bodyOf(joiner), text);
    assert.equal(joiner.joined, true);
  } finally {
    joiner.leave();
  }
}

// A `doc-rows` frame queued behind a `doc-state` whose connection then drops
// is obsolete too: it was sent by the same server on the same socket.
{
  const { base, row1, row2, head } = sourceLog();
  const held = gate();
  const sentQ = [];
  const joiner = createProjectSession({
    send: (message) => sentQ.push(message),
    onState: () => {},
    presenceId: () => "queued-rows-obsolete",
    fetchReference: async () => { await held.promise; return base; },
  });
  try {
    const digest = await digestOf(base);
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest, updates: [],
    });
    const rowsPromise = joiner.rows({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      updates: [encode(row1), encode(row2)],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    joiner.disconnected();
    held.resolve();
    await startPromise;
    await rowsPromise;

    assert.equal(joiner.joined, false, "queued rows from a dropped socket do not join");
    assert.equal(bodyOf(joiner), "", "queued rows are not imported without the base they name");
    assert.equal(sentQ.filter((message) => message.type === "doc-update").length, 0);
  } finally {
    joiner.leave();
  }
}

// Failures are continuations too. A fetch that rejects after teardown must not
// throw at whoever is joining now, and a `restartBaseline` refusal must not
// re-open a document on a socket that has gone.
{
  const { head } = sourceLog();
  const held = gate();
  const sentE = [];
  const joiner = createProjectSession({
    send: (message) => sentE.push(message),
    onState: () => {},
    presenceId: () => "late-error",
    fetchReference: async () => { await held.promise; throw new Error("the base went away"); },
  });
  const startPromise = joiner.start({
    protocol: "librepaper.room.v3", vector: encode(head.encode()),
    ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  joiner.leave();
  held.resolve();
  await startPromise;
  assert.equal(sentE.filter((message) => message.type === "doc-open").length, 0);
}
{
  const { head } = sourceLog();
  const held = gate();
  const sentR = [];
  const joiner = createProjectSession({
    send: (message) => sentR.push(message),
    onState: () => {},
    presenceId: () => "late-restart-baseline",
    fetchReference: async () => {
      await held.promise;
      const error = new Error("that baseline is gone");
      error.restartBaseline = true;
      throw error;
    },
  });
  try {
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    joiner.disconnected();
    held.resolve();
    await startPromise;
    assert.equal(sentR.filter((message) => message.type === "doc-open").length, 0,
      "a refused baseline does not re-open the document on a socket that has gone");
  } finally {
    joiner.leave();
  }
}

// If a referenced baseline expires while this socket is still active, ask
// for the document again using the session's current vector. A local edit
// made while the fetch is pending remains in the document and is advertised
// by that retry.
{
  const { head } = sourceLog();
  const held = gate();
  const entered = gate();
  const sent = [];
  let ambientOpenCalls = 0;
  const previousOpen = globalThis.open;
  globalThis.open = () => {
    ambientOpenCalls += 1;
    return { window: true };
  };
  const joiner = createProjectSession({
    send: (message) => sent.push(message),
    onState: () => {},
    presenceId: () => "active-restart-baseline",
    fetchReference: async () => {
      entered.resolve();
      await held.promise;
      const error = new Error("that baseline is gone");
      error.restartBaseline = true;
      throw error;
    },
  });
  try {
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
    });
    await entered.promise;
    const localId = joiner.addText("local.md", "offline edit");
    held.resolve();
    await startPromise;
    const retries = sent.filter((message) => message.type === "doc-open");
    assert.equal(retries.length, 1);
    assert.equal(retries[0].protocol, "librepaper.room.v3");
    assert.equal(joiner.textOf(localId).toString(), "offline edit");
    assert.equal(VersionVector.decode(decode(retries[0].vector)).compare(joiner.doc.oplogVersion()), 0);
    assert.equal(ambientOpenCalls, 0);
  } finally {
    joiner.leave();
    if (previousOpen === undefined) delete globalThis.open;
    else globalThis.open = previousOpen;
  }
}

// A digest that does not match is still an integrity failure for whoever is
// connected. On a connection that has gone it is nobody's failure: the check
// is skipped rather than raised at the join that replaced it.
{
  const { base, head } = sourceLog();
  const held = gate();
  const joiner = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "late-digest",
    fetchReference: async () => { await held.promise; return base; },
  });
  try {
    const startPromise = joiner.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    joiner.disconnected();
    held.resolve();
    await startPromise;
    assert.equal(bodyOf(joiner), "", "bytes that failed their digest are never imported");
  } finally {
    joiner.leave();
  }

  // The same frame on a live connection still rejects, so the check itself is
  // intact rather than merely unreachable.
  const live = gate();
  const strict = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "live-digest",
    fetchReference: async () => { await live.promise; return base; },
  });
  try {
    const startPromise = strict.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()),
      ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
    });
    live.resolve();
    await assert.rejects(startPromise, /integrity check/);
  } finally {
    strict.leave();
  }
}

// Cancelling a join is not cancelling recoverable work. A disconnect during
// hydration still captures the local baseline, so an edit made offline is
// still waiting for durable coverage when the next socket arrives.
{
  const hydration = gate();
  const statesH = [];
  const sentH = [];
  const editor = createProjectSession({
    send: (message) => sentH.push(message),
    onState: (state) => statesH.push(state),
    presenceId: () => "offline-edit-survives-cancel",
    persistence: { open() { return { hydration: hydration.promise, close() {} }; } },
  });
  try {
    editor.addText("offline.md", "typed while the socket was down");
    const startPromise = editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    editor.disconnected();
    hydration.resolve();
    await startPromise;
    assert.equal(editor.joined, false);
    assert.equal(statesH.at(-1).pending, 1, "the offline edit is still waiting for durable coverage");

    sentH.length = 0;
    await editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    assert.equal(editor.joined, true);
    assert.equal(statesH.at(-1).pending, 1, "a join is not durability");
    assert.equal(sentH.filter((message) => message.type === "doc-update").length, 1,
      "the reconnect offered the offline edit exactly once");
    editor.durable(encode(editor.doc.oplogVersion().encode()));
    assert.equal(statesH.at(-1).pending, 0);
  } finally {
    editor.leave();
  }
}

// An outstanding local write is allowed to finish after the session is left:
// the bytes it puts on disk are what makes the next reload safe. What stops is
// the delivery to a UI that is no longer there.
{
  const statesP = [];
  let events;
  let closes = 0;
  const editor = createProjectSession({
    send: () => {},
    onState: (state) => statesP.push(state),
    presenceId: () => "late-persistence",
    persistence: { open(_doc, handlers) { events = handlers; return { close() { closes += 1; } }; } },
  });
  editor.addText("paper.md", "work");
  events.writing(1);
  assert.equal(statesP.at(-1).localPending, 1);
  editor.leave();
  const reportsAtLeave = statesP.length;
  assert.equal(closes, 1);
  // The adapter is closed, but a write it had already started can still land.
  events.persisted();
  events.failed(new Error("quota full"));
  assert.equal(statesP.length, reportsAtLeave, "a left session delivers no persistence state");
}

// Frames that arrive after teardown are dropped rather than applied to a
// destroyed document.
{
  const { base } = sourceLog();
  const editor = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "late-frames" });
  editor.leave();
  editor.apply(encode(base));
  editor.acknowledge(1);
  editor.durable("");
  assert.equal(editor.joined, false);
}

// An update the server had no room to hold.
//
// The refusal is the whole failure this covers. The edit is in this browser's
// document and nowhere else; the socket is still up, so no reconnect will
// carry it; the server's head did not move, so no `doc-gap` will ask for it;
// and `subscribeLocalUpdates` fires on edits, not on refusals, so without
// something here it takes another keystroke -- which an editor who has
// stopped typing will not make.
{
  const { base, row1, row2, head } = sourceLog();
  const sentR = [];
  const statesR = [];
  // Timers are driven by hand rather than waited on: this is about whether a
  // retry is scheduled at all, and how long it waits, not about the clock.
  const timers = new Map();
  let nextTimer = 1;
  const pressed = createProjectSession({
    send: (message) => sentR.push(message),
    onState: (state) => statesR.push(state),
    presenceId: () => "pressure",
    setTimer: (run, delay) => {
      const id = nextTimer++;
      timers.set(id, { run, delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const fire = () => {
    const [id, timer] = [...timers.entries()].at(-1);
    timers.delete(id);
    timer.run();
    return timer.delay;
  };
  try {
    await pressed.start({ protocol: "librepaper.room.v3", vector: encode(head.encode()), base: encode(base), updates: [] });
    await pressed.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
    const headVector = encode(pressed.doc.oplogVersion().encode());
    sentR.length = 0;

    pressed.addText("refused.md", "work the server could not keep");
    const refused = sentR.filter((message) => message.type === "doc-update");
    assert.equal(refused.length, 1, "the edit went out once");
    const before = bodyOf(pressed);

    // The server refuses it and names its head, which does not cover the edit.
    pressed.pressure(headVector);
    assert.equal(timers.size, 1, "a refusal with nothing scheduled after it is work that is never sent again");
    assert.equal(
      statesR.at(-1).pending, 1,
      "a refused edit is not durable, so it must still read as unsaved",
    );
    assert.equal(bodyOf(pressed), before, "the refused edit is still in this browser's document");
    assert.equal(
      sentR.filter((message) => message.type === "doc-update").length, 1,
      "nothing is resent before the timer fires: an immediate retry is the resend loop this avoids",
    );

    // A second refusal while a retry is already armed schedules nothing more.
    pressed.pressure(headVector);
    assert.equal(timers.size, 1, "refusals stacked into a queue of retries");

    const firstDelay = fire();
    assert.equal(firstDelay, 1000, "the first retry waits a second");
    const resent = sentR.filter((message) => message.type === "doc-update");
    assert.equal(resent.length, 2, "the retry did not resend anything");
    // The resend is an export from the server's head, so a peer that holds
    // only what the server held gets exactly the refused work out of it. That
    // is the claim worth making, and it is stronger than comparing bytes: it
    // says the resent update actually carries the edit.
    {
      const peer = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "peer" });
      try {
        await peer.start({ protocol: "librepaper.room.v3", vector: encode(head.encode()), base: encode(base), updates: [] });
        await peer.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [encode(row1), encode(row2)] });
        peer.apply(resent.at(-1).update);
        assert.equal(
          peer.textOf(peer.idOf("refused.md"))?.toString() ?? "",
          "work the server could not keep",
          "the resent update did not carry the refused edit",
        );
      } finally {
        peer.leave();
      }
    }

    // Still under pressure. The wait doubles rather than repeating, so a long
    // outage is not answered by one client resending as fast as it can be
    // refused.
    pressed.pressure(headVector);
    assert.equal(fire(), 2000);
    pressed.pressure(headVector);
    assert.equal(fire(), 4000);

    // An acknowledgement must not cancel an armed retry. `doc-ack` names
    // batches the server took, and a flush of somebody else's work -- or of
    // this browser's own earlier work -- acknowledges this peer while the
    // refused edit is still refused. Cancelling on that left the one edit
    // that needed resending as the one edit nothing would resend, which is
    // exactly the failure this whole mechanism exists to prevent. It was
    // found by the integration test, not by reasoning, which is why it is
    // pinned here.
    pressed.pressure(headVector);
    assert.equal(timers.size, 1);
    pressed.acknowledge(resent.at(-1).seq);
    assert.equal(timers.size, 1, "an acknowledgement cancelled the resend of work it did not cover");
    // The armed retry keeps the time it was given; what the acknowledgement
    // resets is the wait the NEXT refusal starts from.
    assert.equal(fire(), 8000);
    pressed.pressure(headVector);
    assert.equal(fire(), 1000, "the backoff did not reset when the server started accepting again");

    // A gap recovery can save the refused edit before its timer fires.
    // Only durable coverage proves the resend is obsolete; an unrelated
    // acknowledgement above must still leave it armed.
    pressed.pressure(headVector);
    pressed.gap(headVector);
    const recovered = sentR.filter(message => message.type === "doc-update").at(-1);
    pressed.acknowledge(recovered.seq);
    assert.equal(timers.size, 1, "transport ack alone cannot cancel recovery");
    pressed.durable(encode(pressed.doc.oplogVersion().encode()));
    assert.equal(timers.size, 0, "durable work must not be resent from a stale refusal vector");

    // Partial durable coverage must advance the retry's starting vector
    // without cancelling recovery of a newer refused edit.
    const savedHead = encode(pressed.doc.oplogVersion().encode());
    pressed.addText("later.md", "new unsaved work");
    pressed.pressure(headVector);
    pressed.durable(savedHead);
    assert.equal(timers.size, 1, "partial durability must retain the timer");
    fire();
    const partial = sentR.filter(message => message.type === "doc-update").at(-1);
    const expected = pressed.doc.export({ mode: "update", from: pressed.doc.oplogVersion() });
    assert.ok(decode(partial.update).length > expected.length, "newer work remains in the retry");
    const onlyNew = pressed.doc.export({ mode: "update", from: VersionVector.decode(decode(savedHead)) });
    assert.equal(partial.update, encode(onlyNew), "retry must exclude the already durable prefix");

    // A socket that drops has its own catch-up on rejoin, so an armed retry
    // is dropped rather than firing into nothing.
    pressed.pressure(headVector);
    assert.equal(timers.size, 1);
    pressed.disconnected();
    assert.equal(timers.size, 0, "a retry armed for a socket that has gone would send into nothing");
  } finally {
    pressed.leave();
  }
  assert.equal(timers.size, 0, "leaving a session left a timer running");
}

// A reader never sends updates, so a refusal should not reach one -- but
// nothing here assumes that holds, the same as `doc-gap`.
{
  const reader = createProjectSession({
    send: () => { throw new Error("a reader must not send"); },
    onState: () => {},
    presenceId: () => "reader-pressure",
    mayEdit: false,
    setTimer: () => { throw new Error("a reader must not schedule a resend"); },
  });
  try {
    reader.pressure("");
  } finally {
    reader.leave();
  }
}

// The join trace says where a join stopped: a fresh session has not joined,
// an open is timed and sized, a short advertised head is named, and a
// complete join clears the short facts.
{
  const traced = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "trace-fresh" });
  try {
    const fresh = traced.joinTrace();
    assert.equal(fresh.joinStage, "waiting");
    assert.equal(fresh.stateFrames, 0);
    assert.equal(fresh.openSentAgoMs, null);
    traced.open();
    assert.equal(typeof traced.joinTrace().openSentAgoMs, "number");
    assert.equal(traced.joinTrace().openVectorPeers, 0, "an empty document asks for everything");
    assert.equal(traced.joinTrace().joinStage, "opened", "building the open is not a dropped socket");
    assert.equal(traced.joinTrace().framesSinceOpen, 0);
    assert.equal(traced.joinTrace().shallow, false);
    assert.equal(typeof traced.joinTrace().localVectorPeers, "number");
    assert.equal(traced.joinTrace().storedFound, null, "no persistence adapter reports no stored facts");
    assert.equal(traced.joinTrace().persistenceError, "");
  } finally {
    traced.leave();
  }
}
{
  const { base, row1, row2, head } = sourceLog();
  const short = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "trace-short" });
  try {
    await short.start({ protocol: "librepaper.room.v3", vector: encode(head.encode()), base: "", updates: [] });
    const trace = short.joinTrace();
    assert.equal(trace.joinStage, "short");
    assert.equal(trace.stateFrames, 1);
    assert.equal(trace.framesSinceOpen, 1, "a start frame counts toward the current connection");
    assert.equal(trace.lastStateShape, "inline");
    assert.equal(trace.shallow, false);
    assert.ok(trace.shortMissingPeers >= 1, "the advertised head names a peer the local document lacks");
  } finally {
    short.leave();
  }
  const complete = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "trace-joined" });
  try {
    await complete.start({
      protocol: "librepaper.room.v3",
      vector: encode(head.encode()),
      base: encode(base),
      updates: [encode(row1), encode(row2)],
    });
    const trace = complete.joinTrace();
    assert.equal(trace.joinStage, "joined");
    assert.equal(trace.shortCompare, null);
    assert.equal(trace.shortMissingPeers, null);
  } finally {
    complete.leave();
  }
}

// A join that ends short with no frame left to complete it is reported to
// `onUnjoinable`, because nothing else retries it and the editor would hang
// with the socket open. The report runs after the offline discard, so one
// turn of the event loop is awaited before the calls are checked.
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
const unjoinablePersistence = (discards) => ({
  open: () => ({ hydration: Promise.resolve(), discard: async () => { discards.count += 1; } }),
});
{
  // (a) `doc-rows` that does not cover the advertised head, on an empty
  // document: nothing local can be lost, so the copy is discarded first.
  const { head } = sourceLog();
  const calls = [];
  const discards = { count: 0 };
  const empty = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "unjoinable-empty",
    onUnjoinable: (info) => calls.push(info),
    persistence: unjoinablePersistence(discards),
  });
  try {
    await empty.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [] });
    assert.equal(empty.joined, false);
    await nextTurn();
    assert.deepEqual(calls, [{ empty: true }], "a terminal short on an empty document is reported once");
    assert.equal(discards.count, 1, "the empty offline copy is discarded before the report");
  } finally {
    empty.leave();
  }
}
{
  // (b) A `doc-state` carrying a base is followed by `doc-rows`, so its short
  // is not terminal and nothing is reported or discarded yet.
  const { base, head } = sourceLog();
  const calls = [];
  const discards = { count: 0 };
  const waiting = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "unjoinable-base",
    onUnjoinable: (info) => calls.push(info),
    persistence: unjoinablePersistence(discards),
  });
  try {
    await waiting.start({ protocol: "librepaper.room.v3", vector: encode(head.encode()), base: encode(base), updates: [] });
    assert.equal(waiting.joined, false);
    await nextTurn();
    assert.deepEqual(calls, [], "a base-only short waits for the rows that follow it");
    assert.equal(discards.count, 0);
  } finally {
    waiting.leave();
  }
}
{
  // (c) A terminal short on a document with local edits: the report says so,
  // and the local work is never discarded.
  const { head } = sourceLog();
  const calls = [];
  const discards = { count: 0 };
  const local = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "unjoinable-local",
    onUnjoinable: (info) => calls.push(info),
    persistence: unjoinablePersistence(discards),
  });
  try {
    local.addText("notes.md", "work made offline");
    await local.rows({ protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [] });
    assert.equal(local.joined, false);
    await nextTurn();
    assert.deepEqual(calls, [{ empty: false }], "a terminal short with local work is reported as not empty");
    assert.equal(discards.count, 0, "local work is never discarded");
  } finally {
    local.leave();
  }
}

{
  // A write failure after hydration is reported as a persistence error, and
  // leaves the hydration outcome as it was.
  let captured = null;
  const failing = createProjectSession({
    send: () => {},
    onState: () => {},
    presenceId: () => "trace-write-failure",
    persistence: {
      open(_doc, events) {
        captured = events;
        return { hydration: Promise.resolve(), close() {} };
      },
    },
  });
  try {
    await nextTurn();
    assert.equal(failing.joinTrace().hydration, "done");
    captured.failed(new Error("write"));
    const trace = failing.joinTrace();
    assert.equal(trace.hydration, "done", "a later write failure does not change hydration");
    assert.equal(trace.persistenceError, "write");
    assert.equal(trace.localError, "write");
  } finally {
    failing.leave();
  }
}

// A referenced base that has gone (restartBaseline) abandons the join that
// asked for it. A `doc-rows` queued behind that fetch must not declare the
// retry unjoinable: it is answering a join that no longer exists.
{
  const { head } = sourceLog();
  const sentRestart = [];
  const calls = [];
  const restarting = createProjectSession({
    send: (message) => sentRestart.push(message),
    onState: () => {},
    presenceId: () => "restart-abandons-queue",
    onUnjoinable: (info) => calls.push(info),
    fetchReference: async () => {
      const error = new Error("that baseline is gone");
      error.restartBaseline = true;
      throw error;
    },
  });
  try {
    const startPromise = restarting.start({
      protocol: "librepaper.room.v3", vector: encode(head.encode()), ref: "x", digest: "d", updates: [],
    });
    const rowsPromise = restarting.rows({
      protocol: "librepaper.room.v3", vector: encode(head.encode()), updates: [],
    });
    await Promise.all([startPromise, rowsPromise]);
    await nextTurn();
    assert.deepEqual(calls, [], "a queued rows step from the replaced join does not report unjoinable");
    assert.equal(sentRestart.filter((message) => message.type === "doc-open").length, 1,
      "the retry sends a fresh doc-open");
  } finally {
    restarting.leave();
  }
}

// A copy that could not load on its own is replayed once the server's base is
// in the document. Its changes reach the live doc and the catch-up sends them.
{
  const server = createProjectSession({ send: () => {}, onState: () => {}, presenceId: () => "replay-server" });
  const serverText = server.addText("paper.md", "hello");
  server.doc.commit();
  const base = server.doc.export({ mode: "update" });
  const serverVersion = server.doc.oplogVersion();
  const fork = server.doc.fork();
  fork.getMap("files").get(serverText).insert(5, " offline");
  fork.commit();
  const deferred = fork.export({ mode: "update", from: serverVersion });
  server.leave();

  const sentReplay = [];
  const replayed = createProjectSession({
    send: (message) => sentReplay.push(message),
    onState: () => {},
    presenceId: () => "replay-deferred",
    persistence: {
      open: () => ({ hydration: Promise.resolve(), deferredScopes: () => [{ pieces: [deferred], applied() {} }] }),
    },
  });
  try {
    await replayed.start({
      protocol: "librepaper.room.v3",
      vector: encode(serverVersion.encode()),
      base: encode(base),
      updates: [],
    });
    assert.equal(replayed.joined, true);
    assert.equal(bodyOf(replayed), "hello offline");
    assert.equal(replayed.joinTrace().deferredReplayed, "applied");
    const catchUps = sentReplay.filter((message) => message.type === "doc-update");
    assert.ok(catchUps.length >= 1, "catch-up sends the recovered offline edit");
    // An empty Loro update is still bytes: apply the catch-up to the server's
    // state and check the recovered edit is really in it.
    const check = new LoroDoc();
    check.import(base);
    check.import(decode(catchUps.at(-1).update));
    assert.equal(check.getMap("files").get(serverText).toString(), "hello offline");
  } finally {
    replayed.leave();
  }
}

console.log("project-session: persistence, identity, swap, directory changes, protocol join shapes, doc-gap, acknowledgement boundaries, pressure retry, join cancellation, join trace and unjoinable joins passed");

// Directory commands carry both stable identity and the path the caller saw.
test("directory commands reject stale paths and duplicate files independently", async () => {
  const rules = { extensions: [".md", ".png"], text_extensions: [".md"], asset_extensions: [".png"],
    derived_extensions: [], max_path: 200, max_files: 200, log_quota_bytes: 1000000, storage: { per_owner: 1000000 } };
  const directory = createProjectSession({ send() {} });
  try {
    const original = directory.addText("draft.md", "first\r\nsecond");
    const stale = directory.list()[0];
    directory.relocate([stale], "paper.md", rules, true);
    assert.equal(directory.idOf("draft.md"), "");
    assert.equal(directory.idOf("paper.md"), original);
    assert.throws(() => directory.duplicateEntry(stale, "copy.md", rules), {
      message: "This file changed or was removed. Select it again.",
    });
    assert.throws(() => directory.removeEntries([directory.list()[0], stale]), {
      message: "draft.md: this item changed or was removed. Select it again.",
    });
    assert.deepEqual(directory.list(), [{ id: original, path: "paper.md", kind: "text" }]);

    const copy = directory.duplicateEntry(directory.list()[0], "copy.md", rules);
    assert.notEqual(copy, original);
    assert.equal(directory.idOf("copy.md"), copy);
    assert.equal(directory.textOf(copy).toString(), "first\nsecond");
    directory.textOf(copy).insert(0, "copy: ");
    assert.equal(directory.textOf(original).toString(), "first\nsecond");

    const sha = "c".repeat(64);
    directory.putAsset("figure.png", sha);
    const figure = directory.list().find(({ path }) => path === "figure.png");
    assert.equal(directory.duplicateEntry(figure, "figure-copy.png", rules), "figure-copy.png");
    assert.equal(directory.tree().digests["figure-copy.png"], sha);

    directory.removeFile(copy);
    directory.removeAsset("figure-copy.png");
    assert.equal(directory.textOf(copy), null);
    assert.deepEqual(directory.list().map(({ path }) => path), ["figure.png", "paper.md"]);
  } finally {
    directory.leave();
  }
});

test("removing the final selected descendants cleans the explicit folder", async () => {
  const directory = createProjectSession({ send() {} });
  try {
    directory.addText("chapter/one.md", "one");
    const other = directory.addText("chapter/two.md", "two");
    directory.putAsset("chapter/figure.png", "d".repeat(64));
    directory.removeEntries([directory.list().find(({ id }) => id === other)]);
    assert.deepEqual(directory.folders(), ["chapter"]);
    const chapter = { kind: "folder", path: "chapter" };
    directory.removeEntries([chapter, ...directory.list()]);
    assert.deepEqual(directory.list(), []);
    assert.deepEqual(directory.folders(), []);
  } finally {
    directory.leave();
  }
});

test("render trees reflect pending text and isolate caller-owned maps", async () => {
  const directory = createProjectSession({ send() {} });
  try {
    const id = directory.addText("paper.md", "before");
    const first = directory.tree();
    assert.deepEqual(first.files["paper.md"], { kind: "text", id });
    first.texts["paper.md"] = "tampered";
    delete first.files["paper.md"];
    assert.equal(directory.tree().texts["paper.md"], "before");
    assert.deepEqual(directory.tree().files["paper.md"], { kind: "text", id });
    directory.textOf(id).insert(6, " after");
    assert.equal(directory.tree().texts["paper.md"], "before after");
    directory.doc.commit();
    assert.equal(directory.tree().texts["paper.md"], "before after");
    directory.relocate([{ id, kind: "text", path: "paper.md" }], "renamed.md", { text_extensions: [".md"] }, true);
    assert.deepEqual(Object.keys(directory.tree().texts), ["renamed.md"]);
  } finally {
    directory.leave();
  }
});

for (const [permissions, message] of [
  [{ mayEdit: false }, "This project is read-only."],
  [{ suggestOnly: true }, "You can only suggest changes to the text."],
]) {
  test(permissions.mayEdit === false ? "read-only sessions reject text and file-manager mutations" : "suggest-only directory mutations are rejected", () => {
    const restricted = createProjectSession({ send() {}, ...permissions });
    try {
      const entry = { id: "missing", path: "paper.md", kind: "text" };
      for (const mutate of [
        () => restricted.addText("paper.md"),
        () => restricted.addFolder("chapter", {}),
        () => restricted.relocate([entry], "elsewhere.md", {}, true),
        () => restricted.removeEntries([entry]),
        () => restricted.duplicateEntry(entry, "copy.md", {}),
        () => restricted.removeFile(entry.id),
      ]) {
        assert.throws(mutate, { message });
      }
      if (permissions.suggestOnly) {
        assert.throws(() => restricted.removeAsset("figure.png"), { message });
        assert.throws(() => restricted.putAsset("figure.png", "e".repeat(64)), { message });
      }
      assert.deepEqual(restricted.list(), []);
      assert.deepEqual(restricted.folders(), []);
    } finally {
      restricted.leave();
    }
  });
}

for (const [label, suffix] of [
  ["truncated length header", Uint8Array.of(0)],
  ["truncated batch", Uint8Array.of(0, 0, 0, 2, 0)],
]) {
  test(`referenced rows reject a ${label} before importing any batch`, async () => {
    const { base, head } = sourceLog();
    const blob = new Uint8Array(4 + base.length + suffix.length);
    new DataView(blob.buffer).setUint32(0, base.length);
    blob.set(base, 4);
    blob.set(suffix, 4 + base.length);
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", blob)).toString("hex");
    const joiner = createProjectSession({ send() {}, fetchReference: async () => blob });
    try {
      await assert.rejects(joiner.rows({
        protocol: "librepaper.room.v3", vector: encode(head.encode()), ref: "rows", digest,
      }), { message: "referenced document state failed its integrity check" });
      assert.equal(joiner.joined, false);
      assert.equal(joiner.doc.oplogVersion().length(), 0);
      assert.deepEqual(joiner.list(), []);
    } finally {
      joiner.leave();
    }
  });
}

test("standalone persistence can finish after the session leaves", async () => {
  const records = [];
  let events;
  let finishFlush;
  let closed = 0;
  const standalone = createProjectSession({
    standalone: true,
    send: (message) => assert.fail(`unexpected transport message ${message.type}`),
    onState: (state) => records.push(state),
    persistence: { open(_doc, handlers) {
      events = handlers;
      return {
        flush: () => new Promise((resolve) => { finishFlush = resolve; }),
        close: () => { closed += 1; },
      };
    } },
  });
  let left = false;
  try {
    assert.equal(standalone.joined, true);
    standalone.addText("offline.md", "draft");
    events.writing(3);
    assert.equal(records.at(-1).pending, 3);
    const flush = standalone.persist();
    const reports = records.length;
    standalone.leave();
    left = true;
    events.persisted();
    finishFlush();
    await flush;
    standalone.apply("invalid");
    standalone.applyPresence("invalid");
    standalone.durable("invalid");
    standalone.acknowledge(1);
    assert.equal(closed, 1);
    assert.equal(records.length, reports);
    assert.equal(bodyOf(standalone), "draft");
  } finally {
    if (!left) standalone.leave();
  }
});

test("server durability clears pending work after local storage fails to open", async () => {
  const records = [];
  const interrupted = createProjectSession({
    send() {},
    onState: (state) => records.push(state),
    persistence: { open() { throw new Error("could not open local storage"); } },
  });
  try {
    assert.equal(records.at(-1).local, false);
    assert.equal(records.at(-1).localError, "could not open local storage");
    await interrupted.persist();
    interrupted.addText("offline.md", "draft");
    assert.equal(records.at(-1).pending, 1);
    assert.equal(interrupted.lastAcknowledgedAt(), null);
    interrupted.durable(encode(interrupted.doc.oplogVersion().encode()));
    assert.equal(records.at(-1).pending, 0);
    assert.equal(records.at(-1).localError, "could not open local storage");
    assert.equal(typeof interrupted.lastAcknowledgedAt(), "number");
  } finally {
    interrupted.leave();
  }
});

test("presence records exclude the local browser and deduplicate tabs", async () => {
  const local = { user: { tab: "mine" } };
  const first = { user: { tab: "shared" } };
  const latest = { user: { tab: "shared" } };
  const untabbed = { user: {} };
  const entries = [[1, local], [2, local], [3, null], [4, first], [5, latest], [6, untabbed]];
  assert.deepEqual(uniquePresences(entries, { localClient: 1, localTab: "mine" }), [
    { key: "shared", client: 5, state: latest },
    { key: "client:6", client: 6, state: untabbed },
  ]);
  assert.deepEqual(uniquePresences(null), []);
});

test("participants and carets resolve to the current directory", async () => {
  const directory = createProjectSession({ send() {}, presenceId: () => "local", accountId: "mine" });
  try {
    const file = directory.addText("paper.md", "abcd");
    directory.inFile(file);
    directory.ephemeral.set("user:other-tab", { account: "mine", name: "My Other Tab" });
    directory.ephemeral.set("user:guest", { name: "Grace Brewster Hopper", file });
    directory.ephemeral.set("user:alice-idle", { account: "alice", name: "Alice" });
    directory.ephemeral.set("user:alice-editing", { account: "alice", name: "Alice", file, peer: "9", color: "blue" });
    directory.ephemeral.set("user:unnamed", { file });
    directory.ephemeral.set("unrelated", { name: "Ignored", file });
    assert.deepEqual(directory.participants().sort((a, b) => a.key.localeCompare(b.key)), [
      { key: "account:alice", name: "Alice", colour: "blue", file, peer: "9" },
      { key: "user:guest", name: "Grace Brewster Hopper", colour: "", file, peer: "" },
      { key: "user:unnamed", name: "Anonymous", colour: "", file, peer: "" },
    ]);
    assert.deepEqual(directory.whereEveryoneIs().get(file).sort(), ["?", "A", "GB"]);
    assert.equal(directory.localPresence().file, file);

    const anchor = directory.textOf(file).getCursor(1).encode();
    const head = directory.textOf(file).getCursor(3).encode();
    directory.ephemeral.set("9-cm-cursor", { anchor, head });
    assert.deepEqual(directory.caretOf("9"), { file, anchor: 1, head: 3 });
    directory.ephemeral.set("9-cm-cursor", { anchor });
    assert.deepEqual(directory.caretOf("9"), { file, anchor: 1, head: 1 });
    directory.ephemeral.set("bad-cm-cursor", { anchor: Uint8Array.of(255) });
    assert.equal(directory.caretOf("bad"), null);
    assert.equal(directory.caretOf("unknown"), null);
    directory.removeFile(file);
    assert.equal(directory.caretOf("9"), null);
  } finally {
    directory.leave();
  }
});

test("oversize local updates travel in ordered chunks and replay exactly", () => {
  const sent = [];
  const editor = createProjectSession({ send: (message) => sent.push(message) });
  try {
    // Keep the payload above the chunk limit even if the update compresses text.
    const bytes = Buffer.alloc(720_000);
    let seed = 0x12345678;
    for (let i = 0; i < bytes.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      bytes[i] = seed & 0xff;
    }
    const body = bytes.toString("base64");
    const file = editor.addText("large.md", body);
    const [start, ...rest] = sent;
    const end = rest.pop();
    assert.equal(start.type, "doc-update-start");
    assert.equal(start.chunks, 2);
    assert.equal(rest.length, start.chunks);
    const parts = rest.map((frame, index) => {
      assert.equal(frame.type, "doc-update-chunk");
      assert.equal(frame.seq, start.seq);
      assert.equal(frame.index, index);
      return Buffer.from(frame.update, "base64");
    });
    assert.equal(parts[0].length, 600_000);
    assert.ok(parts[1].length > 0 && parts[1].length <= 600_000);
    assert.deepEqual(end, { type: "doc-update-end", seq: start.seq });

    const update = Buffer.concat(parts);
    assert.equal(update.length, start.size);
    const receiver = new LoroDoc();
    receiver.import(update);
    assert.equal(receiver.getMap("paths").get(file), "large.md");
    assert.equal(receiver.getMap("files").get(file).toString(), body);
    assert.equal(receiver.oplogVersion().compare(editor.doc.oplogVersion()), 0);
    assert.equal(editor.unacknowledgedCount(), 1);
    editor.acknowledge(start.seq);
    assert.equal(editor.unacknowledgedCount(), 0);
  } finally {
    editor.leave();
  }
});

test("presence throttles by key, answers new peers once and cancels delivery on leave", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const sent = [];
  const timers = new Map();
  const heartbeat = new Set();
  const remote = createProjectSession({ send() {}, presenceId: () => "alpha", presenceColour: () => "red" });
  const editor = createProjectSession({
    send: (message) => { if (message.type === "doc-presence") sent.push(message); },
    presenceId: () => "zulu",
    presenceColour: (_seed, taken) => taken.includes("red") ? "blue" : "red",
    setTimer(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimer(callback) { timers.delete(callback); },
    setRepeat(callback) { heartbeat.add(callback); return callback; },
    clearRepeat(callback) { heartbeat.delete(callback); },
  });
  let left = false;
  const flush = () => {
    assert.equal(timers.size, 1);
    const [callback] = timers.keys();
    timers.delete(callback);
    callback();
  };
  // Decode each frame independently so an equal-timestamp entry already in
  // the recipient cannot mask the bytes the sender just published.
  const receive = () => sent.splice(0).map(({ update }) => {
    const recipient = new EphemeralStore(30_000);
    try {
      recipient.apply(decode(update));
      return recipient.getAllStates();
    } finally {
      recipient.destroy();
    }
  });
  try {
    await editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    assert.equal(heartbeat.size, 1);
    assert.equal(receive()[0]["user:zulu"].color, "red");

    editor.inFile("first");
    editor.inFile("latest");
    editor.ephemeral.set("123-cm-cursor", { label: "old" });
    editor.ephemeral.set("123-cm-cursor", { label: "new" });
    assert.equal(sent.length, 0);
    flush();
    assert.equal(sent.length, 2);
    const local = receive();
    assert.deepEqual(local.map((frame) => Object.keys(frame)), [["user:zulu"], ["123-cm-cursor"]]);
    assert.equal(local[0]["user:zulu"].file, "latest");
    assert.deepEqual(local[1]["123-cm-cursor"], { label: "new" });

    const importRemote = () => editor.applyPresence(Buffer.from(remote.ephemeral.encode("user:alpha")).toString("base64"));
    importRemote();
    assert.equal(sent.length, 1, "a new peer gets the local announcement");
    assert.equal(editor.localPresence().color, "blue");
    assert.deepEqual(Object.keys(receive()[0]), ["user:zulu"]);
    flush();
    assert.equal(sent.length, 1, "the new colour is published through the throttle");
    const recoloured = receive()[0];
    assert.deepEqual(Object.keys(recoloured), ["user:zulu"]);
    assert.equal(recoloured["user:zulu"].color, "blue");

    t.mock.timers.tick(1000);
    remote.inFile("other");
    importRemote();
    assert.equal(editor.ephemeral.get("user:alpha").file, "other");
    assert.equal(sent.length, 0, "updates from a known peer are never echoed");
    assert.equal(timers.size, 0);

    editor.inFile("unsent");
    assert.equal(timers.size, 1);
    const [late] = timers.keys();
    editor.leave();
    left = true;
    assert.equal(timers.size, 0);
    assert.equal(heartbeat.size, 0);
    late();
    assert.equal(sent.length, 0);
  } finally {
    if (!left) editor.leave();
    remote.leave();
  }
});

test("read-only asset calls cannot change the server document", async () => {
  const server = new LoroDoc();
  const assets = server.getMap("assets");
  const sha = "a".repeat(64);
  assets.set("existing.png", sha);
  server.commit();
  const serverVersion = server.oplogVersion();
  const updates = [];
  const reader = createProjectSession({
    mayEdit: false,
    send(message) {
      if (!message.type.startsWith("doc-update")) return;
      updates.push(message.type);
      if (message.type === "doc-update") server.import(decode(message.update));
    },
  });
  try {
    await reader.start({
      protocol: "librepaper.room.v3",
      vector: encode(serverVersion.encode()),
      base: Buffer.from(server.export({ mode: "snapshot" })).toString("base64"),
    });
    assert.equal(reader.joined, true);
    assert.deepEqual(reader.list(), [{ id: "existing.png", path: "existing.png", kind: "asset", sha }]);

    for (const mutate of [
      () => reader.putAsset("new.png", sha),
      () => reader.removeAsset("existing.png"),
    ]) {
      try {
        mutate();
      } catch (error) {
        assert.match(error.message, /read-only/);
      }
      assert.deepEqual(updates, []);
      assert.equal(server.oplogVersion().compare(serverVersion), 0);
      assert.deepEqual(assets.toJSON(), { "existing.png": sha });
    }
  } finally {
    reader.leave();
  }
});

test("durable coverage does not account for unread or deferred cache data", async () => {
  for (const cache of [{ failed: true }, { deferredPieces: 1 }]) {
    const reports = [];
    const editor = createProjectSession({
      send: () => {},
      onState: (state) => reports.push(state),
      persistence: { open: () => ({
        hydration: Promise.resolve(),
        hydrationFacts: () => cache,
      }) },
    });
    try {
      editor.addText("paper.md", "latest edits");
      await editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
      editor.durable(encode(editor.doc.oplogVersion().encode()));
      assert.equal(reports.at(-1).pending, 0);
      assert.equal(reports.at(-1).serverDurable, false);
    } finally {
      editor.leave();
    }
  }
});

test("failed hydration permits close only with a protected copy and durable live edits", async () => {
  for (const [cache, mayClose] of [
    [{ failed: true, deferredPieces: 0 }, false],
    [{ failed: true, failedCopyPreserved: true }, false],
    [{ failed: true, failedCopyPreserved: true, deferredPieces: 1 }, false],
    [{ failed: true, failedCopyPreserved: true, deferredPieces: 0 }, true],
  ]) {
    let state;
    let failHydration;
    const hydration = new Promise(resolve => { failHydration = resolve; });
    const failure = new Error("could not read saved edits");
    const editor = createProjectSession({
      send() {},
      onState: (value) => { state = value; },
      persistence: {
        open(_doc, events) {
          return {
            hydration: hydration.then(() => events.failed(failure)),
            hydrationFacts: () => cache,
          };
        },
      },
    });
    try {
      const file = editor.addText("paper.md", "first edit");
      editor.durable(encode(editor.doc.oplogVersion().encode()));
      assert.equal(state.canCloseAfterHydrationFailure, false, "the hydration target is not known yet");
      editor.textOf(file).insert(0, "new ");
      editor.doc.commit();
      failHydration();
      await editor.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
      assert.equal(state.canCloseAfterHydrationFailure, false, "the earlier receipt misses the latest edit");
      editor.durable(encode(editor.doc.oplogVersion().encode()));
      assert.equal(state.canCloseAfterHydrationFailure, mayClose);
      assert.equal(state.serverDurable, false, "the server receipt says nothing about the unread copy");
    } finally {
      editor.leave();
    }
  }
});

test("checked rename moves text and assets and rejects missing entries and read-only sessions", () => {
  const rules = { text_extensions: [".md"], asset_extensions: [".png"] };
  const directory = createProjectSession({ send: () => {}, onState: () => {} });
  const reader = createProjectSession({ send: () => {}, onState: () => {}, mayEdit: false });
  try {
    const textId = directory.addText("before.md", "body");
    directory.relocate([{ id: textId, kind: "text", path: "before.md" }], "after.md", rules, true);
    assert.equal(directory.list().find((file) => file.id === textId)?.path, "after.md");

    const sha = "a".repeat(64);
    directory.putAsset("figure.png", sha);
    directory.relocate([{ id: "figure.png", kind: "asset", path: "figure.png" }], "renamed.png", rules, true);
    assert.equal(directory.list().some((file) => file.path === "figure.png"), false);
    assert.equal(directory.list().find((file) => file.path === "renamed.png")?.sha, sha);

    const missingText = { id: "missing-id", kind: "text", path: "missing.md" };
    const missingAsset = { id: "missing.png", kind: "asset", path: "missing.png" };
    assert.throws(() => directory.relocate([missingText], "ghost.md", rules, true), /changed or was removed/);
    assert.throws(() => directory.relocate([missingAsset], "ghost.png", rules, true), /changed or was removed/);
    assert.equal(directory.list().some((file) => file.path.startsWith("ghost")), false);
    assert.throws(() => reader.relocate([missingText], "ghost.md", rules, true), /read-only/);
  } finally {
    directory.leave();
    reader.leave();
  }
});

test("projected text paths follow pending, imported and rules changes", () => {
  const session = createProjectSession({ send: () => {} });
  const main = session.addText("paper.md", "hello");
  try {
    assert.equal(session.pathOf(main), "paper.md");
    assert.equal(session.idOf("paper.md"), main);

    session.paths.set(main, "draft.md");
    assert.equal(session.pathOf(main), "draft.md");
    assert.equal(session.idOf("paper.md"), "");
    session.paths.set(main, "paper.md");
    session.doc.commit();
    assert.equal(session.pathOf(main), "paper.md");

    const peer = new LoroDoc();
    const baseline = session.doc.oplogVersion();
    peer.import(session.doc.export({ mode: "update" }));
    peer.getMap("paths").set(main, "moved.md");
    peer.commit();
    session.doc.import(peer.export({ mode: "update", from: baseline }));
    assert.equal(session.pathOf(main), "moved.md");
    assert.equal(session.idOf("moved.md"), main);

    session.setRules({ text_extensions: [".tex"], asset_extensions: [] });
    assert.equal(session.pathOf(main), "");
    assert.equal(session.idOf("moved.md"), "");
    session.setRules({ text_extensions: [".md"], asset_extensions: [] });
    assert.equal(session.pathOf(main), "moved.md");

    session.removeFile(main);
    assert.equal(session.pathOf(main), "");
  } finally {
    session.leave();
  }
});

test("a terminal short requests server-first retry only for a healthy, durable cache", async () => {
  const { base, head } = sourceLog();
  const cases = [
    { name: "covered cache", retry: true },
    { name: "no durable coverage", omitDurable: true },
    { name: "unacknowledged local edit", edit: true },
    { name: "pending local persistence", writing: true },
    { name: "failed hydration", failHydration: true },
    { name: "failed cache", facts: { failed: true } },
    { name: "failed access scope", facts: { secondaryError: "unread suggestions" } },
    { name: "deferred cache", facts: { deferredPieces: 1 } },
    { name: "no hydrated copy", facts: { found: false } },
  ];
  for (const scenario of cases) {
    const calls = [];
    let discardCount = 0;
    const session = createProjectSession({
      send() {},
      onUnjoinable: info => calls.push(info),
      persistence: {
        open(doc, events) {
          doc.import(base);
          const hydration = Promise.resolve().then(() => {
            if (scenario.failHydration) events.failed(new Error("could not inspect cache"));
            else events.hydrated();
            if (scenario.writing) events.writing();
          });
          return {
            hydration,
            hydrationFacts: () => ({ found: true, deferredPieces: 0, ...scenario.facts }),
            discard() { discardCount++; },
          };
        },
      },
    });
    try {
      if (scenario.edit) session.addText("unsent.md", "local work");
      const vector = encode(head.encode());
      await session.rows({ protocol: "librepaper.room.v3", vector,
        durableVector: scenario.omitDurable ? undefined : vector, updates: [] });
      assert.equal(session.joined, false, scenario.name);
      assert.deepEqual(calls, [scenario.retry ? { empty: false, serverFirst: true } : { empty: false }], scenario.name);
      assert.equal(discardCount, 0, scenario.name);
    } finally {
      session.leave();
    }
  }
});

test("standalone hydration settles the joined state", async () => {
  const session = createProjectSession({
    send() {},
    standalone: true,
    presenceId: () => "standalone-test",
    persistence: {
      open(_doc, events) {
        events.hydrated();
        return { hydration: Promise.resolve(), close() {} };
      },
    },
  });
  try {
    assert.equal(session.joined, false);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(session.joined, true);
  } finally {
    session.leave();
  }
});

test("a current referenced-base failure is rethrown", async () => {
  const { head } = sourceLog();
  const joiner = createProjectSession({
    send() {},
    presenceId: () => "current-reference-error",
    fetchReference: async () => { throw new Error("reference unavailable"); },
  });
  try {
    await assert.rejects(
      joiner.start({
        protocol: "librepaper.room.v3", vector: encode(head.encode()),
        ref: "https://example.test/base", digest: "0".repeat(64), updates: [],
      }),
      /reference unavailable/,
    );
  } finally {
    joiner.leave();
  }
});

test("rename before announcement and heartbeat lifecycle cover connected and disconnected states", async () => {
  let heartbeat;
  let cleared = 0;
  const session = createProjectSession({
    send() {},
    name: "Initial",
    accountId: "initial-account",
    presenceId: () => "rename-lifecycle",
    presenceColour: () => "blue",
    setRepeat(callback) {
      heartbeat = callback;
      return 1;
    },
    clearRepeat() { cleared++; },
  });
  try {
    session.rename("", "");
    await session.start({ protocol: "librepaper.room.v3", vector: "", updates: [] });
    session.rename("Signed in", "account-2");
    heartbeat();
    session.disconnected();
    assert.ok(cleared >= 1, "disconnect stops the heartbeat");
    heartbeat();
  } finally {
    session.leave();
  }
});

test("a join answer that arrives damaged is dropped whole and the next open recovers", async () => {
  const source = new LoroDoc();
  source.getMap("paths").set("a1", "main.md");
  source.commit();
  const base = source.export({ mode: "snapshot" });
  const sha = async (bytes) => Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
  const head = { protocol: "librepaper.room.v3", vector: encode(source.oplogVersion().encode()) };
  // The referenced bytes of a rows frame: a length, then that many bytes.
  const cutHeader = new Uint8Array([0, 0]);
  const cutBody = new Uint8Array([0, 0, 0, 9, 1]);
  let answer;
  const failures = [];
  const options = { send: () => ({ ok: true }), onState: () => {}, fetchReference: () => answer() };
  const watched = createProjectSession({ ...options, onJoinFailed: (error) => failures.push(error.message) });
  // The callback is optional.
  const unwatched = createProjectSession(options);
  try {
    for (const session of [watched, unwatched]) {
      // A fetch may reject with something that is not an Error.
      answer = () => Promise.reject("offline");
      await assert.rejects(session.start({ ...head, ref: "/base", digest: "0" }), /offline/);
      assert.equal(await session.rows({ ...head, updates: [encode(base)] }), false, "the rest of that answer is ignored");
      assert.equal(session.joined, false);
      for (const bytes of [cutHeader, cutBody]) {
        session.open();
        answer = async () => bytes;
        await assert.rejects(session.rows({ ...head, ref: "/rows", digest: await sha(bytes) }));
        assert.equal(session.joined, false);
      }
      session.open();
      answer = async () => base;
      await session.start({ ...head, ref: "/base", digest: await sha(base) });
      await session.rows({ ...head, updates: [] });
      assert.equal(session.joined, true);
    }
    assert.equal(failures.length, 3);
  } finally {
    watched.leave();
    unwatched.leave();
  }
});
