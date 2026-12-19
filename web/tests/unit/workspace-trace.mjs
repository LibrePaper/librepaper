import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc } from "loro-crdt";
import { createEditHistory } from "../../src/lib/edit-history.js";
import { planSourceEdits, readEditSnapshot, submitEditTransaction } from "../../src/lib/edit-transactions.js";
import { createProjectSession } from "../../src/lib/project-session.js";

const protocol = "librepaper.room.v3";
const encode = bytes => Buffer.from(bytes).toString("base64");
const decode = encoded => Buffer.from(encoded, "base64");
const head = doc => encode(doc.oplogVersion().encode());

function client(name, persistence, mayEdit = true) {
  const sent = [];
  let state;
  let closed = false;
  const session = createProjectSession({
    presenceId: () => name,
    send: message => { if (message.type === "doc-update") sent.push(message); },
    onState: current => { state = current; },
    persistence, mayEdit,
  });
  const history = createEditHistory(session.doc, { mergeInterval: 0 });
  return {
    session, history, sent, state: () => state,
    close() {
      if (closed) return;
      closed = true;
      history.destroy();
      session.leave();
    },
  };
}

// Keep the persistence test double at the storage boundary. A fresh session
// must hydrate from the saved bytes before it receives anything from the room.
function disk() {
  let saved;
  return {
    open(doc, events) {
      return {
        hydration: Promise.resolve().then(() => {
          if (saved) doc.import(saved);
          events.hydrated();
        }),
        async flush() {
          events.writing(1);
          saved = doc.export({ mode: "snapshot" });
          events.persisted();
        },
      };
    },
  };
}

async function trace(operations) {
  const server = new LoroDoc();
  const persistence = disk();
  let local = client("local", persistence);
  const peer = client("peer");
  const delivery = [];
  const remoteRows = [];
  const undoStack = [];
  let left = "0", right = "0", path = "paper.md", dirty = false;
  let seenRight = right, seenLeft = left, seenPath = path;
  let stage = "bootstrap";
  let fileId, containerId;

  function observed({ session, state }) {
    return {
      files: session.list().map(({ id, path }) => ({ id, path })),
      source: session.textOf(fileId)?.toString(),
      containerId: session.textOf(fileId)?.id,
      pending: state()?.pending,
      vector: [...session.doc.oplogVersion().toJSON()].map(([id, count]) => [id, String(count)]).sort(),
    };
  }

  function check(replica, source, filename) {
    const actual = observed(replica);
    assert.deepEqual(actual.files, [{ id: fileId, path: filename }], "file identity and path");
    assert.equal(actual.containerId, containerId, "text container identity");
    assert.equal(actual.source, source, "model source");
  }

  function sendToServer(replica) {
    const rows = replica.sent.splice(0);
    for (const { update, seq } of rows) {
      server.import(decode(update));
      replica.session.acknowledge(seq);
    }
    return rows.map(({ update }) => update);
  }

  function edit(replica, lane, old, next) {
    if (old === next) return;
    const { session, history } = replica;
    const filename = session.list()[0].path;
    const readSnapshot = () => readEditSnapshot(session.doc, fileId, filename, session.doc.opCount());
    const live = readSnapshot();
    // The two writers own separate regions and never replace their immutable
    // lane markers. The model can compose their values without CRDT rules.
    let prefix = 0;
    while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
    const from = (lane === "left" ? 1 : live.source.indexOf("|") + 2) + prefix;
    const plan = planSourceEdits(live, [{
      from, to: from + old.length - prefix, insert: next.slice(prefix), expected: old.slice(prefix),
    }]);
    assert.ok(plan, "valid source plan");
    const result = history.runRpc(() => submitEditTransaction(plan, {
      readSnapshot, history, anchors: session.anchors, anchorMemory: session.anchorMemory,
    }), fileId);
    assert.equal(result.accepted, true, "accepted source transaction");
  }

  try {
    fileId = local.session.addText(path, "L0|R0");
    containerId = local.session.textOf(fileId).id;
    sendToServer(local);
    const baseline = head(server);
    await peer.session.start({ protocol, vector: baseline, updates: [encode(server.export({ mode: "update" }))] });
    sendToServer(peer);
    await local.session.start({ protocol, vector: baseline, updates: [] });
    sendToServer(local);
    local.session.durable(baseline);
    local.session.disconnected();
    for (const operation of operations) {
      stage = operation.kind;
      switch (operation.kind) {
        case "local": {
          const next = operation.remove ? left.slice(0, -1) : left + operation.insert;
          edit(local, "left", left, next);
          if (next !== left) {
            undoStack.push(left);
            left = next;
            dirty = true;
          }
          break;
        }
        case "peer": {
          const next = operation.remove ? right.slice(0, -1) : right + operation.insert;
          edit(peer, "right", right, next);
          right = next;
          for (const update of sendToServer(peer)) remoteRows.push({ label: operation.label, update });
          break;
        }
        case "undo":
          assert.equal(local.history.undo(), undoStack.length > 0, "local undo availability");
          await Promise.resolve();
          if (undoStack.length) {
            left = undoStack.pop();
            dirty = true;
          }
          break;
        case "rename":
          local.session.renameFile(fileId, operation.path);
          path = operation.path;
          dirty = true;
          break;
        case "reconnect": {
          // Drop all captured socket transmissions while disconnected. The
          // reconnect must send the missing history in its own catch-up.
          local.sent.length = 0;
          const rows = remoteRows.splice(0);
          if (operation.reverse) rows.reverse();
          delivery.push(rows.map(row => row.label));
          const from = server.oplogVersion();
          await local.session.rows({ protocol, vector: encode(from.encode()), updates: rows.map(row => row.update) });
          assert.equal(local.session.joined, true, "joined across reordered rows");
          seenRight = right;
          const expectedUpdate = encode(local.session.doc.export({ mode: "update", from }));
          assert.equal(local.sent.length, 1, "reconnect sends exactly one catch-up frame");
          assert.equal(local.sent[0].update, expectedUpdate, "catch-up exports exactly the history beyond the room head");
          const [update] = sendToServer(local);
          peer.session.apply(update);
          seenLeft = left;
          seenPath = path;
          assert.equal(local.state().pending > 0, dirty, "transport acknowledgement versus durability");
          assert.equal(local.session.doc.oplogVersion().compare(peer.session.doc.oplogVersion()), 0, "replica convergence");
          assert.equal(local.session.doc.oplogVersion().compare(server.oplogVersion()), 0, "room convergence");
          local.session.durable(head(server));
          assert.equal(local.state().pending, 0, "durable room coverage");
          dirty = false;
          local.session.disconnected();
          break;
        }
        case "reload": {
          await local.session.persist();
          const persistedVersion = local.session.doc.oplogVersion();
          local.close();
          local = client("reloaded", persistence);
          // Start against an empty head to await hydration without supplying
          // any source update that could mask a broken local restore.
          await local.session.start({ protocol, vector: "", updates: [] });
          assert.equal(local.session.doc.oplogVersion().compare(persistedVersion), 0, "hydrated document version");
          local.session.disconnected();
          undoStack.length = 0;
          dirty = true;
          break;
        }
        case "reader-round-trip": {
          // Match collab.join, which attaches browser storage only to editors.
          await local.session.persist();
          local.close();
          const room = {
            protocol, vector: head(server), updates: [encode(server.export({ mode: "update" }))],
          };
          const reader = client("reader", undefined, false);
          try {
            await reader.session.start(room);
            assert.equal(reader.session.joined, true, "reader joined the room");
            assert.throws(() => reader.session.renameFile(fileId, "denied.md"), /read-only/);
            check(reader, `L${seenLeft}|R${right}`, seenPath);
            assert.equal(reader.session.doc.oplogVersion().compare(server.oplogVersion()), 0, "reader contains only room history");
            assert.equal(reader.sent.length, 0, "reader sends no document updates");
            assert.equal(reader.state().pending, 0, "reader has no pending uploads");
          } finally {
            reader.close();
          }
          local = client("returning-editor", persistence);
          await local.session.start(room);
          assert.equal(local.session.joined, true, "editor rejoined the room");
          seenRight = right;
          undoStack.length = 0;
          local.session.disconnected();
          break;
        }
      }
      check(local, `L${left}|R${seenRight}`, path);
      check(peer, `L${seenLeft}|R${right}`, seenPath);
    }
  } catch (error) {
    return {
      stage, assertion: error.message.split("\n")[0], delivery,
      expected: { local: { source: `L${left}|R${seenRight}`, path }, peer: { source: `L${seenLeft}|R${right}`, path: seenPath } },
      observed: { local: observed(local), peer: observed(peer) },
      error: error.stack,
    };
  } finally {
    local.close();
    peer.close();
  }
  return null;
}

function generated(seed) {
  let state = seed >>> 0;
  function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 16;
  }
  const operations = [];
  for (let round = 0; round < 3; round++) {
    const count = 4 + next() % 5;
    for (let index = 0; index < count; index++) {
      operations.push({
        kind: index < 2 || (index > 2 && next() % 2 === 0) ? "peer" : "local",
        label: `${round}.${index}`, insert: String.fromCharCode(97 + next() % 26),
        remove: index >= 2 && next() % 3 === 0,
      });
    }
    operations.push({ kind: "rename", path: `draft-${round}.md` });
    if (next() % 2) operations.push({ kind: "undo" });
    operations.push({ kind: "reconnect", reverse: next() % 2 === 0 });
  }
  operations.push({ kind: "local", insert: "!" }, { kind: "reload" }, { kind: "reconnect", reverse: true });
  operations.push(
    { kind: "local", insert: String.fromCharCode(97 + next() % 26) },
    { kind: "rename", path: "offline-role.md" },
    { kind: "reader-round-trip" },
    { kind: "reconnect", reverse: next() % 2 === 0 },
  );
  return operations;
}

async function exercise(seed, operations) {
  let failure = await trace(operations);
  if (!failure) return;
  // Delete individual steps until none can be removed while preserving the
  // failing assertion. The operations retain their original delivery labels.
  let minimized = operations.slice();
  for (let index = 0; index < minimized.length;) {
    const candidate = minimized.filter((_, position) => position !== index);
    const result = await trace(candidate);
    if (result?.stage === failure.stage && result.assertion === failure.assertion) {
      minimized = candidate;
      failure = result;
      index = 0;
    } else index++;
  }
  assert.fail(JSON.stringify({ seed, minimized, ...failure }, null, 2));
}

test("offline undo across a rename survives reversed peer rows and reload", async () => {
  await exercise("regression", [
    { kind: "local", insert: "x" },
    { kind: "peer", label: "first", insert: "a" },
    { kind: "rename", path: "renamed.md" },
    { kind: "peer", label: "second", insert: "b" },
    { kind: "undo" },
    { kind: "reconnect", reverse: true },
    { kind: "local", insert: "y" },
    { kind: "reload" },
    { kind: "reconnect", reverse: false },
  ]);
});

test("a clean reconnect after durable coverage stays saved", async () => {
  await exercise("clean-reconnect", [
    { kind: "local", insert: "x" },
    { kind: "reconnect" },
    { kind: "reconnect" },
  ]);
});

const replaySeed = process.env.WORKSPACE_TRACE_SEED;
if (replaySeed !== undefined) {
  assert.ok(/^\d+$/.test(replaySeed) && Number(replaySeed) <= 0xffffffff,
    "WORKSPACE_TRACE_SEED must be a decimal integer from 0 through 4294967295");
}
const seeds = replaySeed === undefined ? [0, 1, 42, 2026, 0x5eed, 0xdeadbeef] : [Number(replaySeed)];
for (const seed of seeds) {
  test(`workspace state trace seed ${seed}`, async () => {
    await exercise(seed, generated(seed));
  });
}
