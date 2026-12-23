// A join step that fails with the socket open: the edits typed meanwhile must
// still reach the server, and the page must say so while they have not. Drives
// the real opening, collaboration and session against a fake room.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText } from "loro-crdt";
import { loadRunes } from "../helpers/runes.mjs";
import { createProjectSession } from "../../src/lib/project-session.js";
import { createReaderCollaboration } from "../../src/lib/reader/collaboration.js";

const { createOpening } = await loadRunes(new URL("../../src/lib/reader/opening.svelte.js", import.meta.url));

// Long enough for a join step, digest included, to finish.
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const encode = (bytes) => Buffer.from(bytes).toString("base64");
const decode = (text) => new Uint8Array(Buffer.from(text, "base64"));
const PROTOCOL = "librepaper.room.v3";

function timers() {
  const pending = new Map();
  let next = 0;
  return {
    set: (run, delay) => { pending.set(++next, { run, delay }); return next; },
    clear: (id) => pending.delete(id),
    delays: () => [...pending.values()].map((timer) => timer.delay),
    fire() {
      const due = [...pending.values()];
      pending.clear();
      for (const timer of due) timer.run();
    },
  };
}

// The server's log: a base sent by reference, then one row on top of it.
async function serverLog() {
  const doc = new LoroDoc();
  const text = doc.getMap("files").setContainer("a1", new LoroText());
  doc.getMap("paths").set("a1", "main.md");
  text.insert(0, "base");
  doc.commit();
  const base = doc.export({ mode: "snapshot" });
  const before = doc.oplogVersion();
  text.insert(4, " and a row");
  doc.commit();
  const row = doc.export({ mode: "update", from: before });
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", base)).toString("hex");
  const vector = encode(doc.oplogVersion().encode());
  return {
    doc,
    base,
    state: { type: "doc-state", protocol: PROTOCOL, vector, durableVector: vector, ref: "/base", digest },
    rows: { type: "doc-rows", protocol: PROTOCOL, vector, durableVector: vector, updates: [encode(row)] },
  };
}

async function harness() {
  const server = await serverLog();
  const retries = timers();
  const grace = timers();
  const rooms = [];
  const unjoinable = [];
  const failures = [];
  const control = { fetchFails: true };
  const lifecycle = createOpening({
    slug: "paper",
    setTimer: grace.set,
    clearTimer: grace.clear,
    canRender: () => true,
    onUnjoinable: (info) => unjoinable.push(info),
    openFailed: (error) => failures.push(error),
    loadCollab: async () => ({
      join: (options) => createProjectSession({
        ...options,
        persistence: {
          open(_doc, events) {
            events.hydrated();
            return { hydration: Promise.resolve(), hydrationFacts: () => ({ deferredPieces: 0 }), close() {} };
          },
        },
        fetchReference: async () => {
          if (control.fetchFails) throw new Error("could not fetch the document");
          return server.base;
        },
      }),
    }),
    createCollaboration: (options) => createReaderCollaboration({
      ...options,
      setTimer: retries.set,
      clearTimer: retries.clear,
      fetcher: async () => ({ ok: true, json: async () => ({ created_at: "c", role: "editor" }) }),
      openRoom: (_slug, roomOptions) => {
        const room = {
          ...roomOptions,
          sent: [],
          closed: false,
          send(message) { this.sent.push(message); return { ok: true }; },
          close() { this.closed = true; },
        };
        rooms.push(room);
        return room;
      },
    }),
  });
  await lifecycle.prepare({ role: "editor", created_at: "c" });
  await rooms[0].onConnected(true);
  const answer = async () => {
    lifecycle.receive(server.state);
    lifecycle.receive(server.rows);
    await tick();
  };
  return { server, retries, grace, rooms, unjoinable, failures, control, lifecycle, answer };
}

const frames = (room) => room.sent.filter((message) => message.type !== "doc-presence");
const types = (room) => frames(room).map((message) => message.type);

test("a failed fetch is retried on a new socket and the edits typed between arrive once", async () => {
  const { server, retries, grace, rooms, unjoinable, failures, control, lifecycle, answer } = await harness();
  try {
    await answer();
    assert.equal(lifecycle.session.joined, false);
    assert.deepEqual(unjoinable, [], "rows without their base are not taken for an unjoinable document");
    assert.deepEqual(retries.delays(), [2000]);
    assert.deepEqual(failures, [], "a failure that is retried shows nothing of its own");
    lifecycle.session.addText("typed.md", "typed while unjoined");
    assert.deepEqual(types(rooms[0]), ["doc-open"]);

    assert.equal(lifecycle.state.unsent, false, "nothing is said before a join is overdue");
    retries.fire();
    assert.equal(rooms[0].closed, true);
    assert.equal(rooms.length, 2);
    await rooms[1].onConnected(true);
    grace.fire();
    assert.equal(lifecycle.state.unsent, true, "the retry did not restart the wait");
    assert.equal(lifecycle.report(), "Edits are kept in this browser and have not reached the server.");

    control.fetchFails = false;
    await answer();
    assert.equal(lifecycle.session.joined, true);
    assert.equal(lifecycle.state.unsent, false);
    assert.deepEqual(retries.delays(), []);
    assert.deepEqual(types(rooms[1]), ["doc-open", "doc-update"]);
    const update = decode(frames(rooms[1])[1].update);
    server.doc.import(update);
    server.doc.import(update);
    const bodies = [...server.doc.getMap("files").values()].map(String);
    assert.deepEqual(bodies.sort(), ["base and a row", "typed while unjoined"]);
  } finally {
    await lifecycle.close({ teardown: true });
  }
});

test("an ordinary reconnect says nothing", async () => {
  const { grace, control, rooms, lifecycle, answer } = await harness();
  try {
    control.fetchFails = false;
    await answer();
    assert.deepEqual(grace.delays(), []);
    rooms[0].onConnected(false);
    await rooms[0].onConnected(true);
    assert.equal(grace.delays().length, 1);
    await answer();
    assert.deepEqual(grace.delays(), []);
    assert.equal(lifecycle.state.unsent, false);
  } finally {
    await lifecycle.close({ teardown: true });
  }
});

test("a long outage keeps the source editable and retries at the cap", async () => {
  const { retries, rooms, failures, lifecycle, answer } = await harness();
  const fail = async () => {
    await answer();
    const [delay] = retries.delays();
    retries.fire();
    await rooms.at(-1).onConnected(true);
    return delay;
  };
  try {
    const delays = [];
    for (let attempt = 0; attempt < 12; attempt += 1) delays.push(await fail());
    assert.deepEqual(delays, [2000, 4000, 8000, 16000, ...Array(8).fill(30000)]);
    assert.equal(lifecycle.state.lost, false);
    assert.equal(lifecycle.capabilities.source, true);
    assert.equal(lifecycle.capabilities.directory, true);
    assert.deepEqual(failures, []);

    rooms.at(-1).onConnected(false);
    await rooms.at(-1).onConnected(true);
    assert.equal(await fail(), 2000, "a dropped socket starts the backoff again");
  } finally {
    await lifecycle.close({ teardown: true });
  }
});

test("a frame from an older protocol fails every time and is not retried", async () => {
  const { server, retries, rooms, failures, lifecycle } = await harness();
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      lifecycle.receive({ ...server.state, protocol: "librepaper.room.v2" });
      await tick();
    }
    assert.equal(failures.length, 2);
    for (const error of failures) assert.match(error.message, /newer LibrePaper version/);
    assert.deepEqual(retries.delays(), []);
    assert.equal(rooms.length, 1);
  } finally {
    await lifecycle.close({ teardown: true });
  }
});

test("a copy that can never join reports it, keeps its edits pending and stays read-only", async () => {
  const { retries, rooms, unjoinable, lifecycle } = await harness();
  try {
    lifecycle.session.addText("offline.md", "unsent");
    const ahead = new LoroDoc();
    ahead.getText("t").insert(0, "history this copy cannot reach");
    ahead.commit();
    lifecycle.receive({ type: "doc-rows", protocol: PROTOCOL, vector: encode(ahead.oplogVersion().encode()), updates: [] });
    await tick();
    assert.deepEqual(unjoinable, [{ empty: false }]);
    assert.ok(lifecycle.state.persistence.pending);
    assert.deepEqual(retries.delays(), [], "a short join is not a failed step");
    assert.equal(rooms.length, 1);
    lifecycle.giveUp();
    assert.equal(lifecycle.state.lost, true);
    assert.equal(lifecycle.capabilities.directory, false);
    assert.equal(lifecycle.report(), "Edits are kept in this browser and have not reached the server.");
  } finally {
    await lifecycle.close({ teardown: true });
  }
});

test("stored edits that cannot be replayed are reported in the session state", async () => {
  const { base, state, rows } = await serverLog();
  const states = [];
  const session = createProjectSession({
    send() {},
    onState: (next) => states.push(next),
    fetchReference: async () => base,
    persistence: {
      open() {
        return { deferredScopes: () => [{ pieces: [new Uint8Array([1, 2, 3])], applied() {} }], close() {} };
      },
    },
  });
  try {
    await session.receiveJoin("doc-state", state);
    await session.receiveJoin("doc-rows", rows);
    assert.equal(session.joined, true);
    assert.equal(states.at(-1).replayFailed, true);
  } finally {
    session.leave();
  }
});
