import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc } from "loro-crdt";
import { createEditHistory } from "../../src/lib/edit-history.js";
import { planSourceEdits, readEditBinding, submitEditTransaction } from "../../src/lib/edit-transactions.js";
import { createProjectSession } from "../../src/lib/project-session.js";

const protocol = "librepaper.room.v3";
const rules = { text_extensions: [".md"] };
const encode = bytes => Buffer.from(bytes).toString("base64");
const decode = encoded => Buffer.from(encoded, "base64");
const head = doc => encode(doc.oplogVersion().encode());

function sendToServer(replica, server) {
  const rows = replica.sent.splice(0);
  for (const { update, seq } of rows) {
    server.import(decode(update));
    replica.session.acknowledge(seq);
  }
  return rows.map(({ update }) => update);
}

function client(name, persistence, mayEdit = true, peerId) {
  const sent = [];
  let state;
  let closed = false;
  const session = createProjectSession({
    presenceId: () => name,
    send: message => { if (message.type === "doc-update") sent.push(message); },
    onState: current => { state = current; },
    persistence, mayEdit,
  });
  if (peerId !== undefined) session.doc.setPeerId(peerId);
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
    snapshotBytes: () => saved?.byteLength ?? 0,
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

  function edit(replica, lane, old, next) {
    if (old === next) return;
    const { session, history } = replica;
    const filename = session.list()[0].path;
    const readBinding = () => readEditBinding(session.doc, fileId, filename, session.doc.opCount());
    const { snapshot: live } = readBinding();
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
      readBinding, history, anchors: session.anchors, anchorMemory: session.anchorMemory,
    }), fileId);
    assert.equal(result.accepted, true, "accepted source transaction");
  }

  try {
    fileId = local.session.addText(path, "L0|R0");
    containerId = local.session.textOf(fileId).id;
    sendToServer(local, server);
    const baseline = head(server);
    await peer.session.start({ protocol, vector: baseline, updates: [encode(server.export({ mode: "update" }))] });
    sendToServer(peer, server);
    await local.session.start({ protocol, vector: baseline, updates: [] });
    sendToServer(local, server);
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
          for (const update of sendToServer(peer, server)) remoteRows.push({ label: operation.label, update });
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
          local.session.relocate([{ id: fileId, kind: "text", path }], operation.path, rules, true);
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
          const [update] = sendToServer(local, server);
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
            assert.throws(() => reader.session.relocate([{ id: fileId, kind: "text", path: seenPath }], "denied.md", rules, true), /read-only/);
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

test("concurrent undo preserves peer sentinel through delayed delivery and rename", async () => {
  const server = new LoroDoc();
  const [editor, peer] = [client("undo-editor", undefined, true, 71), client("undo-peer", undefined, true, 72)];
  let fileId;
  try {
    fileId = editor.session.addText("before.md", "left|right");
    const [initial] = sendToServer(editor, server);
    assert.ok(initial, "initial document update");
    const baseline = head(server);
    await peer.session.start({ protocol, vector: baseline, updates: [initial] });
    sendToServer(peer, server);
    await editor.session.start({ protocol, vector: baseline, updates: [] });

    // Both replace the left token from the same baseline. The peer's edit
    // carries a disjoint sentinel in the right region, which must survive the
    // editor's local undo regardless of which concurrent update arrives first.
    const editToken = (replica, from, to, expected, insert) => {
      const readBinding = () => readEditBinding(replica.session.doc, fileId, replica.session.list()[0].path, replica.session.doc.opCount());
      const plan = planSourceEdits(readBinding().snapshot, [{ from, to, expected, insert }]);
      assert.ok(plan);
      const result = replica.history.runRpc(() => submitEditTransaction(plan, {
        readBinding, history: replica.history, anchors: replica.session.anchors, anchorMemory: replica.session.anchorMemory,
      }), fileId);
      assert.equal(result.accepted, true, "source edit accepted");
      return result;
    };
    editToken(editor, 0, 4, "left", "local");
    editToken(peer, 0, 4, "left", "peer");
    editToken(peer, 10, 10, "", "#");
    const peerUpdates = sendToServer(peer, server);
    editor.session.relocate([{ id: fileId, kind: "text", path: "before.md" }], "after.md", rules, true);
    assert.equal(editor.history.undo(), true);
    assert.equal(editor.session.textOf(fileId).toString(), "left|right", "local undo restores only the local edit before peer delivery");
    for (const update of peerUpdates.reverse()) editor.session.apply(update);
    const editorUpdates = sendToServer(editor, server);
    for (const update of editorUpdates) peer.session.apply(update);
    assert.equal(editor.session.list()[0].id, fileId);
    assert.equal(editor.session.list()[0].path, "after.md");
    const expected = editor.session.textOf(fileId).toString();
    // Undo inserts fresh text before receiving the peer replacement. Both
    // insertions must survive once, in the order selected by the CRDT.
    assert.match(expected, /^(?:leftpeer|peerleft)\|right#$/);
    assert.equal(peer.session.textOf(fileId).toString(), expected, "peer receives exact final content");
    assert.equal(peer.session.list()[0].id, fileId);
    assert.equal(peer.session.list()[0].path, "after.md");
    assert.equal(server.getMap("files").get(fileId).toString(), expected);
    assert.equal(editor.session.doc.oplogVersion().compare(peer.session.doc.oplogVersion()), 0);
  } finally {
    editor.close(); peer.close();
  }
});

function overlapSchedule(seed, variant) {
  let state = seed >>> 0;
  function pick(size) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % size;
  }

  const from = 1 + pick(5);
  const to = from + 4 + pick(8 - from);
  const whole = [from, to];
  const ranges = {
    exact: { offline: whole, writer: whole, deleter: whole },
    nested: { offline: [from + 1, to - 1], writer: whole, deleter: [from + 1, to] },
    staggered: { offline: [from + 1, to - 1], writer: [from + 2, to], deleter: [from, to - 2] },
  }[variant];
  const offline = pick(3);
  const writer = (offline + 1 + pick(2)) % 3;
  const deleter = 3 - offline - writer;
  const joinRows = ["insert", "delete"];
  joinRows.splice(pick(3), 0, "other-delete");
  joinRows.splice(pick(joinRows.length + 1), 0, "insert");

  return {
    ranges, offline, writer, deleter, joinRows,
    inserts: [String.fromCharCode(65 + pick(26)), String.fromCharCode(97 + pick(26))],
    deliverCatchupFirst: pick(2) === 0,
  };
}

async function overlappingTrace(seed, variant) {
  const schedule = overlapSchedule(seed, variant);
  const { ranges, inserts, joinRows } = schedule;
  const server = new LoroDoc();
  const replicas = [0, 1, 2].map(index => client(`overlap-${index}`, undefined, true, index + 1));
  const offline = replicas[schedule.offline];
  const writer = replicas[schedule.writer];
  const deleter = replicas[schedule.deleter];
  const source = "<0123456789>";
  const deletedOffsets = Array.from(source, (_, offset) =>
    Object.values(ranges).some(([from, to]) => from <= offset && offset < to));
  // Each schedule has a contiguous deletion union. Its complement must
  // survive exactly, on either side of the concurrent inserts.
  const prefix = source.slice(0, deletedOffsets.indexOf(true));
  const suffix = source.slice(deletedOffsets.lastIndexOf(true) + 1);
  const expectedInserts = [...inserts].sort().join("");
  let stage = "bootstrap";
  let fileId;

  function receive(replica) {
    assert.equal(replica.sent.length, 1, "one outgoing update");
    const { update, seq } = replica.sent.shift();
    server.import(decode(update));
    replica.session.acknowledge(seq);
    return update;
  }

  function edit(replica, from, to, expected, insert) {
    const { session, history } = replica;
    const readBinding = () => readEditBinding(session.doc, fileId, "overlap.md", session.doc.opCount());
    const plan = planSourceEdits(readBinding().snapshot, [{ from, to, expected, insert }]);
    assert.ok(plan, "overlapping source plan");
    const result = history.runRpc(() => submitEditTransaction(plan, {
      readBinding, history, anchors: session.anchors, anchorMemory: session.anchorMemory,
    }), fileId);
    assert.equal(result.accepted, true, "accepted overlapping edit");
  }

  function checkSource(actual, middle) {
    assert.equal(actual.slice(0, prefix.length), prefix, "untouched prefix");
    assert.equal(actual.slice(-suffix.length), suffix, "untouched suffix");
    // The two unique inserts must each survive once. Their relative order
    // belongs to Loro, so the oracle makes no assertion about that order.
    assert.equal([...actual.slice(prefix.length, -suffix.length)].sort().join(""), middle,
      "deleted base characters and exact surviving inserts");
  }

  try {
    fileId = replicas[0].session.addText("overlap.md", source);
    const baselineUpdate = receive(replicas[0]);
    const baseline = head(server);
    for (const replica of replicas) {
      await replica.session.start({
        protocol, vector: baseline, durableVector: baseline, updates: [baselineUpdate],
      });
      assert.equal(replica.session.joined, true, "baseline joined");
      receive(replica);
      assert.equal(replica.state().pending, 0, "baseline durable");
    }

    stage = "concurrent edits";
    offline.session.disconnected();
    edit(offline, ...ranges.offline, source.slice(...ranges.offline), inserts[0]);
    edit(writer, ...ranges.writer, source.slice(...ranges.writer), "");
    const deletion = receive(writer);
    const [writerStart] = ranges.writer;
    edit(writer, writerStart, writerStart, "", inserts[1]);
    const insertion = receive(writer);
    edit(deleter, ...ranges.deleter, source.slice(...ranges.deleter), "");
    const otherDeletion = receive(deleter);
    for (const [replica, [from, to], insert] of [
      [offline, ranges.offline, inserts[0]],
      [writer, ranges.writer, inserts[1]],
      [deleter, ranges.deleter, ""],
    ]) {
      assert.equal(replica.session.textOf(fileId).toString(),
        source.slice(0, from) + insert + source.slice(to), "source before peer delivery");
    }

    stage = "reconnect with delayed and reordered rows";
    const rows = { insert: insertion, delete: deletion, "other-delete": otherDeletion };
    const beforeCatchup = server.oplogVersion();
    const beforeCatchupHead = head(server);
    offline.sent.length = 0;
    await offline.session.rows({
      protocol, vector: beforeCatchupHead, durableVector: beforeCatchupHead,
      updates: joinRows.map(label => rows[label]),
    });
    assert.equal(offline.session.joined, true, "joined after dependent row arrived before its prerequisite");
    checkSource(offline.session.textOf(fileId).toString(), expectedInserts);
    assert.equal(offline.sent[0]?.update,
      encode(offline.session.doc.export({ mode: "update", from: beforeCatchup })),
      "only history missing from the room is uploaded");
    const catchup = receive(offline);
    assert.ok(offline.state().pending > 0, "acknowledgement leaves offline edits pending");
    offline.session.durable(beforeCatchupHead);
    assert.ok(offline.state().pending > 0, "stale durable head cannot cover offline edits");

    stage = "replica convergence";
    for (const [replica, updates] of [
      [writer, [otherDeletion]],
      [deleter, [insertion, deletion, insertion]],
    ]) {
      const deliveries = schedule.deliverCatchupFirst ? [catchup, ...updates] : [...updates, catchup];
      for (const update of [...deliveries, catchup]) replica.session.apply(update);
    }
    const roomSource = server.getMap("files").get(fileId).toString();
    checkSource(roomSource, expectedInserts);
    for (const replica of replicas) {
      assert.equal(replica.session.textOf(fileId).toString(), roomSource, "identical room and replica source");
      assert.equal(replica.session.doc.oplogVersion().compare(server.oplogVersion()), 0, "identical room and replica vectors");
      replica.session.durable(head(server));
      assert.equal(replica.state().pending, 0, "complete durable head covers local edits");
    }
  } catch (error) {
    const observed = replicas.map(replica => ({
      source: fileId && replica.session.textOf(fileId)?.toString(),
      pending: replica.state()?.pending,
      vector: head(replica.session.doc),
    }));
    const evidence = { seed, variant, stage, schedule, prefix, suffix, expectedInserts, observed, room: head(server) };
    // Keep assertion failures distinct from exceptions in the mutation runner.
    if (error?.code === "ERR_ASSERTION") assert.fail(JSON.stringify({ ...evidence, assertion: error.message }, null, 2));
    throw new Error(JSON.stringify(evidence), { cause: error });
  } finally {
    for (const replica of replicas) replica.close();
  }
}

for (const seed of seeds) {
  for (const variant of ["exact", "nested", "staggered"]) {
    test(`${variant} overlapping workspace edits seed ${seed}`, () => overlappingTrace(seed, variant));
  }
}

const extendedProjectTrace = process.env.WORKSPACE_LONG_TRACE === "1";

test("long-lived project retains historical files across concurrent edits and reloads", async t => {
  const rounds = extendedProjectTrace ? 24 : 4;
  const editsPerWriter = extendedProjectTrace ? 128 : 8;
  const path = "paper.md";
  const server = new LoroDoc();
  const persistence = disk();
  let nextPeerId = 81;
  let editor = client("long-editor", persistence, true, nextPeerId++);
  const peer = client("long-peer", undefined, true, nextPeerId++);
  const checkpoints = [];
  const metrics = { edits: 0, snapshotBytes: 0, maxSnapshotBytes: 0, reloadMs: 0, historicalReadMs: 0 };
  const started = performance.now();
  const initialMemory = process.memoryUsage();
  let fileId;
  let left = "";
  let right = "";

  function synchronize() {
    const localRows = sendToServer(editor, server);
    const peerRows = sendToServer(peer, server);
    for (const update of localRows) peer.session.apply(update);
    for (const update of peerRows) editor.session.apply(update);
    for (const replica of [editor, peer]) {
      assert.equal(replica.session.doc.oplogVersion().compare(server.oplogVersion()), 0);
      replica.session.durable(head(server));
      assert.equal(replica.state().pending, 0);
    }
  }

  function append(replica, offset, insert) {
    const { session, history } = replica;
    const readBinding = () => readEditBinding(session.doc, fileId, path, session.doc.opCount());
    const plan = planSourceEdits(readBinding().snapshot, [{ from: offset, to: offset, expected: "", insert }]);
    assert.ok(plan);
    const result = history.runRpc(() => submitEditTransaction(plan, {
      readBinding, history, anchors: session.anchors, anchorMemory: session.anchorMemory,
    }), fileId);
    assert.equal(result.accepted, true);
    metrics.edits++;
  }

  function checkLive(replica) {
    assert.deepEqual(replica.session.list().map(({ id, path }) => ({ id, path })),
      fileId ? [{ id: fileId, path }] : []);
    if (fileId) assert.equal(replica.session.textOf(fileId).toString(), `${left}|${right}`);
  }

  function retainCheckpoint(round) {
    checkpoints.push({
      round, frontiers: server.oplogFrontiers(), fileId,
      source: fileId ? `${left}|${right}` : undefined,
    });
  }

  try {
    fileId = editor.session.addText(path, "|");
    sendToServer(editor, server);
    const baseline = head(server);
    await editor.session.start({ protocol, vector: baseline, updates: [] });
    await peer.session.start({ protocol, vector: baseline, updates: [encode(server.export({ mode: "update" }))] });

    for (let round = 0; round < rounds; round++) {
      // The writers append at opposite ends of an immutable delimiter. Each
      // sees its own operations immediately and the other writer's in a batch.
      const leftLengthAtStart = left.length;
      for (let edit = 0; edit < editsPerWriter; edit++) {
        const a = String.fromCharCode(97 + (round + edit) % 26);
        const b = String.fromCharCode(65 + (round * 3 + edit) % 26);
        append(editor, left.length, a);
        append(peer, leftLengthAtStart + 1 + right.length, b);
        left += a;
        right += b;
      }
      synchronize();
      checkLive(editor);
      checkLive(peer);
      if (round === 0 || round === Math.floor(rounds / 2)) retainCheckpoint(round);

      if (round % 3 === 1) {
        const deletedId = fileId;
        editor.session.removeFile(deletedId);
        fileId = undefined;
        synchronize();
        checkLive(editor);
        checkLive(peer);
        if (round === 1) retainCheckpoint(round);
        fileId = editor.session.addText(path, "|");
        assert.notEqual(fileId, deletedId, "recreated path has a new file identity");
        left = "";
        right = "";
        synchronize();
      }

      const reloadStarted = performance.now();
      await editor.session.persist();
      metrics.snapshotBytes = persistence.snapshotBytes();
      metrics.maxSnapshotBytes = Math.max(metrics.maxSnapshotBytes, metrics.snapshotBytes);
      editor.close();
      editor = client("long-editor", persistence, true, nextPeerId++);
      // Send no room updates so successful hydration requires the saved bytes.
      const vector = head(server);
      await editor.session.start({ protocol, vector, durableVector: vector, updates: [] });
      metrics.reloadMs += performance.now() - reloadStarted;
      assert.equal(editor.session.joined, true, `joined after reload ${round}`);
      assert.equal(editor.session.doc.oplogVersion().compare(server.oplogVersion()), 0,
        `reloaded room version at round ${round}`);
      checkLive(editor);
    }

    const historicalReadStarted = performance.now();
    for (const checkpoint of checkpoints) {
      const historical = editor.session.doc.forkAt(checkpoint.frontiers);
      const paths = historical.getMap("paths");
      assert.deepEqual(paths.toJSON(), checkpoint.fileId ? { [checkpoint.fileId]: path } : {},
        `historical file identities and paths at round ${checkpoint.round}`);
      if (checkpoint.fileId) {
        assert.equal(historical.getMap("files").get(checkpoint.fileId)?.toString(), checkpoint.source,
          `historical source at round ${checkpoint.round}`);
      }
    }
    metrics.historicalReadMs = performance.now() - historicalReadStarted;
    checkLive(editor);
    checkLive(peer);
    assert.equal(metrics.edits, rounds * editsPerWriter * 2);
  } finally {
    const memory = process.memoryUsage();
    t.diagnostic(JSON.stringify({
      ...metrics, elapsedMs: performance.now() - started,
      heapDeltaBytes: memory.heapUsed - initialMemory.heapUsed,
      rssDeltaBytes: memory.rss - initialMemory.rss,
    }));
    editor.close();
    peer.close();
  }
});
