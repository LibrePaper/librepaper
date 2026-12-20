// The opening sequence, driven without a page: the role, the room, the
// session frames and what Ctrl-S says. Every effect the page would have is a
// recording callback, so the order of the sequence can be asserted from inside
// the callbacks themselves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRunes } from "../helpers/runes.mjs";

const { createOpening } = await loadRunes(new URL("../../src/lib/reader/opening.svelte.js", import.meta.url));

const tick = () => new Promise(setImmediate);

// A session that records what the room told it, and a collaboration that hands
// it out and keeps the options it was made with.
function fakeSession() {
  const calls = [];
  const session = {
    calls,
    receiveJoin: async (kind, event) => {
      calls.push([kind, event]);
      if (session.failWith) throw session.failWith;
    },
    gap: (vector) => calls.push(["gap", vector]),
    apply: (update) => calls.push(["apply", update]),
    applyPresence: (update) => calls.push(["presence", update]),
    acknowledge: (upTo) => calls.push(["ack", upTo]),
    durable: (vector) => calls.push(["durable", vector]),
  };
  return session;
}

function harness(overrides = {}) {
  const log = [];
  const made = [];
  const sessions = [];
  const lifecycle = createOpening({
    slug: "paper",
    key: "k",
    loadCollab: async () => { log.push("loadCollab"); return { fake: true }; },
    createCollaboration: (options) => {
      const collaboration = {
        options,
        closed: 0,
        close() { this.closed++; },
        start(document_) {
          log.push(["collaboration.start", document_.role]);
          if (!options.sourceSync) return null;
          const session = fakeSession();
          sessions.push(session);
          options.onSession(session);
          return session;
        },
      };
      made.push(collaboration);
      return collaboration;
    },
    roleKnown: (document_) => log.push(["roleKnown", lifecycle.state.mayEdit, lifecycle.state.openedLocally, document_.role]),
    formatKnown: (format) => log.push(["formatKnown", lifecycle.state.mayEdit, format]),
    canRender: () => true,
    noRenderer: (format) => log.push(["noRenderer", format]),
    refreshProjection: async () => { log.push("refreshProjection"); },
    editorReady: (format) => log.push(["editorReady", lifecycle.state.mayEdit, lifecycle.state.settled, format]),
    ...overrides,
  });
  return { lifecycle, log, made, sessions };
}

// An editor's role is settled before anything that depends on it runs.
{
  const { lifecycle, log, made } = harness();
  await lifecycle.prepare({ role: "editor", source_format: "typst", local_copy: true });
  assert.deepEqual(log, [
    ["roleKnown", true, true, "editor"],
    ["formatKnown", true, "typst"],
    "loadCollab",
    ["collaboration.start", "editor"],
    ["editorReady", true, true, "typst"],
  ]);
  assert.equal(made[0].options.sourceSync, true);
  assert.equal(made[0].options.getCanEdit(), true);
  assert.equal(lifecycle.state.settled, true);
  assert.ok(lifecycle.session, "the session is kept");
  assert.equal(lifecycle.collaboration, made[0]);
}

test("a superseded prepare does not announce the old editor format", async () => {
  let resumeFirst;
  const firstLoad = new Promise(resolve => { resumeFirst = resolve; });
  let loads = 0;
  const { lifecycle, log, made } = harness({
    loadCollab: () => ++loads === 1 ? firstLoad : Promise.resolve({ fake: true }),
  });
  const first = lifecycle.prepare({ role: "editor", source_format: "typst" });
  await lifecycle.prepare({ role: "editor", source_format: "latex" });
  resumeFirst({ fake: true });
  await first;

  assert.equal(made.length, 1);
  assert.equal(lifecycle.collaboration, made[0]);
  assert.deepEqual(log.filter(entry => entry[0] === "editorReady"), [["editorReady", true, true, "latex"]]);
});

// A reader never joins CRDT sync: no module, no format, and the projection is
// fetched once the room is open.
{
  const { lifecycle, log, made } = harness();
  await lifecycle.prepare({ role: "commenter", source_format: "latex" });
  assert.equal(lifecycle.state.mayEdit, false);
  assert.deepEqual(log, [
    ["roleKnown", false, false, "commenter"],
    ["collaboration.start", "commenter"],
    "refreshProjection",
  ]);
  assert.equal(made[0].options.sourceSync, false);
  assert.equal(made[0].options.collab, null);
}

// A format nothing can draw says so, settles, and never starts.
{
  const { lifecycle, log, made } = harness({ canRender: () => false });
  await lifecycle.prepare({ role: "owner", source_format: "typst" });
  assert.deepEqual(log, [["roleKnown", true, false, "owner"], ["formatKnown", true, "typst"], ["noRenderer", "typst"]]);
  assert.equal(lifecycle.state.settled, true);
  assert.equal(made.length, 0);
}

// An empty project has no format and so needs no renderer.
{
  const { lifecycle, log } = harness({ canRender: () => false });
  await lifecycle.prepare({ role: "editor" });
  assert.deepEqual(log.at(-1), ["editorReady", true, true, ""]);
  assert.ok(!log.some((entry) => entry[0] === "noRenderer"));
}

// Quarto is recognized from the execution engine when no source format is set.
{
  const { lifecycle, log } = harness();
  await lifecycle.prepare({ role: "editor", source_format: "", execution_engine: "quarto" });
  assert.deepEqual(log.find((entry) => entry[0] === "formatKnown"), ["formatKnown", true, "quarto"]);
  const other = harness();
  await other.lifecycle.prepare({ role: "editor", source_format: "", execution_engine: "other" });
  assert.deepEqual(other.log.find((entry) => entry[0] === "formatKnown"), ["formatKnown", true, ""]);
}

// A page torn down while the CRDT loaded does not create a collaboration.
{
  let gone = false;
  const { lifecycle, made } = harness({ disposed: () => gone, loadCollab: async () => { gone = true; return {}; } });
  await lifecycle.start({ role: "editor" });
  assert.equal(made.length, 0);
  assert.equal(lifecycle.session, null);
}

// Starting again closes the room before it.
{
  const { lifecycle, made } = harness();
  await lifecycle.start({ role: "editor" });
  await lifecycle.start({ role: "editor" });
  assert.equal(made[0].closed, 1);
  await lifecycle.close();
  assert.equal(made[1].closed, 1);
}

// A controlled close flushes before retiring the collaboration.
{
  const { lifecycle, made } = harness();
  await lifecycle.start({ role: "editor" });
  let resolveFlush;
  const order = [];
  lifecycle.session.persist = () => { order.push("flush"); return new Promise((resolve) => { resolveFlush = resolve; }); };
  made[0].close = () => order.push("close");
  const closing = lifecycle.close();
  assert.equal(lifecycle.state.mayEdit, false, "writes are gated before the flush");
  assert.equal(lifecycle.receive({ type: "doc-update", update: "late" }), false, "late room frames are ignored");
  assert.equal(made[0].closed, 0, "resources stay available until the flush settles");
  resolveFlush();
  assert.deepEqual(await closing, { persisted: true, error: null });
  assert.deepEqual(order, ["flush", "close"]);
}

// Closing during the lazy CRDT load invalidates the pending open.
{
  let resolveLoad;
  const { lifecycle, made } = harness({ loadCollab: () => new Promise((resolve) => { resolveLoad = resolve; }) });
  const starting = lifecycle.start({ role: "editor" });
  await lifecycle.close();
  resolveLoad({ fake: true });
  await starting;
  assert.equal(made.length, 0);
  assert.equal(lifecycle.session, null);
}

// Repeated close calls share the same flush and result, including when a
// writable session has persistence work outstanding.
{
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "editor", source_format: "latex" });
  assert.equal(lifecycle.state.mayEdit, true);
  let resolveFlush;
  let flushes = 0;
  lifecycle.session.persist = () => { flushes++; return new Promise((resolve) => { resolveFlush = resolve; }); };
  lifecycle.state.persistence = { pending: 1, local: false, localPending: 1, localError: "", joined: true };
  const first = lifecycle.close();
  const second = lifecycle.close();
  assert.equal(first, second);
  assert.equal(lifecycle.atRisk, true, "a failed/uncovered local target remains guarded while closing");
  assert.equal(flushes, 1);
  lifecycle.state.persistence = { pending: 1, local: true, localPending: 0, localError: "", joined: true };
  resolveFlush();
  assert.deepEqual(await first, { persisted: true, error: null });
  assert.equal(made[0].closed, 1);
}
{
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "editor", source_format: "latex" });
  lifecycle.state.persistence = { pending: 1, local: false, localPending: 0, localError: "", joined: true };
  lifecycle.session.persist = async () => {};
  assert.deepEqual(await lifecycle.close(), { persisted: false, error: null });
  assert.equal(made[0].closed, 0);
  assert.equal(lifecycle.capabilities.source, false);
  made[0].options.onMessage({ type: "doc-ack", upTo: 2 });
  assert.deepEqual(lifecycle.session.calls, [["ack", 2]]);
  assert.equal(lifecycle.atRisk, true, "transport acknowledgement is not durability");
  lifecycle.session.durable = () => {
    made[0].options.onState({ pending: 0, local: false, localPending: 0, localError: "", joined: true });
  };
  made[0].options.onMessage({ type: "doc-durable" });
  assert.equal(lifecycle.atRisk, false);
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(made[0].closed, 1);
}
{
  const { lifecycle, made } = harness();
  await lifecycle.start({ role: "editor" });
  const failure = new Error("quota exceeded");
  lifecycle.session.persist = async () => { throw failure; };
  const result = await lifecycle.close();
  assert.equal(result.persisted, false);
  assert.equal(result.error, failure);
  assert.equal(made[0].closed, 0);
  assert.deepEqual(await lifecycle.close({ teardown: true }), result);
  assert.equal(made[0].closed, 1);
}

// An exception while retiring the room leaves the close operation retryable.
{
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "editor", source_format: "typst" });
  const failure = new Error("room close failed");
  let closeAttempts = 0;
  made[0].close = () => {
    if (++closeAttempts === 1) throw failure;
  };

  await assert.rejects(lifecycle.close(), (error) => error === failure);
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(closeAttempts, 2);
}

// After a persistence error the same session can be flushed again while
// commands and delayed session callbacks remain gated.
{
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "suggester" });
  const active = lifecycle.session;
  let attempts = 0;
  active.persist = async () => {
    attempts++;
    if (attempts === 1) throw new Error("storage unavailable");
    made[0].options.onState({ pending: 1, local: true, localPending: 0, localError: "", joined: true });
  };
  made[0].options.onState({ pending: 1, local: false, localPending: 0, localError: "storage unavailable", joined: true });
  assert.equal((await lifecycle.close()).persisted, false);
  assert.equal(lifecycle.atRisk, true);
  assert.equal(made[0].closed, 0);

  made[0].options.onSession(fakeSession());
  await lifecycle.prepare({ role: "owner" });
  assert.equal(lifecycle.session, active);
  assert.deepEqual(lifecycle.capabilities, { source: false, directory: false, suggestOnly: false });
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(attempts, 2);
  assert.equal(lifecycle.atRisk, false);
  assert.equal(made[0].closed, 1);
}

// A permanent local write failure blocks closing until the session positively
// confirms server durability. In particular, pending: 0 does not suffice.
test("controlled close requires durable coverage after permanent storage failure", async () => {
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "editor" });
  const error = new Error("quota full");
  const failed = { pending: 0, local: false, localPending: 0, localError: error.message, joined: true };
  lifecycle.session.persist = async () => { throw error; };
  made[0].options.onState(failed);
  assert.equal(lifecycle.atRisk, true);
  assert.deepEqual(await lifecycle.close(), { persisted: false, error });
  assert.equal(made[0].closed, 0);

  made[0].options.onState({ ...failed, serverDurable: true });
  assert.equal(lifecycle.atRisk, false);
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(made[0].closed, 1);
});

// Failed hydration can leave the local copy intact while the server covers
// all live edits. The close should succeed even though flush still rejects.
test("controlled close can retire a preserved unread cache after live work is covered", async () => {
  const { lifecycle, made } = harness();
  await lifecycle.prepare({ role: "editor" });
  const error = new Error("could not read saved edits");
  const failed = {
    pending: 0, local: false, localPending: 0, localError: error.message, joined: true,
    serverDurable: false, canCloseAfterHydrationFailure: false,
  };
  lifecycle.session.persist = async () => { throw error; };
  made[0].options.onState(failed);
  assert.deepEqual(await lifecycle.close(), { persisted: false, error });
  assert.equal(lifecycle.atRisk, true);
  assert.equal(made[0].closed, 0);

  made[0].options.onState({ ...failed, canCloseAfterHydrationFailure: true });
  assert.equal(lifecycle.state.persistence.serverDurable, false);
  assert.equal(lifecycle.atRisk, false);
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(made[0].closed, 1);
});

// A secondary read error is reported once. A healthy primary can still
// save live work when closing, but Ctrl-S cannot reassure about the copy.
test("an unread suggestion cache blocks save reassurance", async () => {
  const errors = [];
  const { lifecycle, made } = harness({
    localStorageFailed: () => assert.fail("the primary cache is healthy"),
    suggestionsUnavailable: (error) => errors.push(error),
  });
  await lifecycle.prepare({ role: "editor" });
  const secondaryError = "could not read stored suggestions";
  const primary = {
    pending: 1, local: true, localPending: 0, localError: "", joined: true,
    secondaryError, unresolvedCache: true, serverDurable: false,
  };
  lifecycle.session.persist = async () => {};
  made[0].options.onState(primary);
  made[0].options.onState({ ...primary, pending: 0 });
  assert.deepEqual(errors, [secondaryError]);
  assert.equal(lifecycle.atRisk, false);
  lifecycle.state.connected = true;
  assert.equal(lifecycle.report(), "", "the online notice must account for unread suggestions");
  lifecycle.state.connected = false;
  assert.equal(lifecycle.report(), "", "the offline notice must account for unread suggestions");
  assert.deepEqual(await lifecycle.close(), { persisted: true, error: null });
  assert.equal(made[0].closed, 1);
});

// A standalone session is seeded with the session that was just made.
{
  const seeded = [];
  const { lifecycle } = harness({ seed: async (session) => { seeded.push(session); } });
  await lifecycle.start({ role: "editor" });
  assert.deepEqual(seeded, [lifecycle.session]);
}

// Connection, peers, persistence and session events follow into state first.
{
  const heard = [];
  const { lifecycle, made } = harness({
    onConnected: (up) => heard.push(["connected", up, lifecycle.state.connected]),
    onSession: (active) => heard.push(["session", active === lifecycle.session]),
    localStorageFailed: (error) => heard.push(["failed", error]),
  });
  await lifecycle.prepare({ role: "editor", source_format: "latex" });
  const { options } = made[0];
  options.onConnected(true);
  options.onConnected(false);
  assert.deepEqual(heard, [["session", true], ["connected", true, true], ["connected", false, false]]);
  options.onPeers(3);
  options.onPeers(2);
  assert.equal(lifecycle.state.peers, 3, "the count only grows through the callback");
  const next = { pending: 1, local: true, localPending: 0, localError: "quota", joined: true };
  options.onState(next);
  options.onState({ ...next, pending: 2 });
  options.onState({ ...next, localError: "other" });
  assert.deepEqual(heard.filter((entry) => entry[0] === "failed"), [["failed", "quota"], ["failed", "other"]]);
  assert.equal(lifecycle.state.persistence.localError, "other");
  const replacement = fakeSession();
  options.onSession(replacement);
  assert.equal(lifecycle.session, replacement);
  assert.deepEqual(heard.at(-1), ["session", true]);
}

// A disposed page ignores peers and persistence.
{
  let gone = false;
  const { lifecycle, made } = harness({ disposed: () => gone, localStorageFailed: () => assert.fail("disposed") });
  await lifecycle.start({ role: "editor" });
  gone = true;
  made[0].options.onPeers(9);
  made[0].options.onState({ pending: 0, local: false, localPending: 0, localError: "x", joined: false });
  assert.equal(lifecycle.state.peers, 1);
  assert.equal(lifecycle.state.persistence.localError, "");
}

// Session frames.
{
  const painted = [];
  const failed = [];
  const { lifecycle, sessions } = harness({ paint: () => painted.push(true), openFailed: (error) => failed.push(error.message) });
  assert.equal(lifecycle.receive({ type: "doc-update", update: "x" }), true, "no session is not a reason to refuse the frame");
  await lifecycle.start({ role: "editor" });
  const session = sessions[0];
  assert.equal(lifecycle.receive({ type: "doc-state", count: 4 }), true);
  assert.deepEqual(session.calls.at(-1), ["doc-state", { type: "doc-state", count: 4 }]);
  assert.equal(lifecycle.state.peers, 4);
  await tick();
  assert.equal(painted.length, 1);
  assert.equal(lifecycle.receive({ type: "doc-rows" }), true);
  assert.deepEqual(session.calls.at(-1), ["doc-rows", { type: "doc-rows" }]);
  await tick();
  assert.equal(painted.length, 2);
  for (const [event, expected] of [
    [{ type: "doc-gap", vector: "v" }, ["gap", "v"]],
    [{ type: "doc-update", update: "u" }, ["apply", "u"]],
    [{ type: "doc-presence", update: "p" }, ["presence", "p"]],
    [{ type: "doc-ack", upTo: 7 }, ["ack", 7]],
    [{ type: "doc-ack" }, ["ack", 0]],
    [{ type: "doc-durable", vector: "d" }, ["durable", "d"]],
  ]) {
    assert.equal(lifecycle.receive(event), true, event.type);
    assert.deepEqual(session.calls.at(-1), expected);
  }
  assert.equal(lifecycle.receive({ type: "doc-peers", count: 2 }), true);
  assert.equal(lifecycle.state.peers, 2);
  assert.equal(lifecycle.receive({ type: "doc-peers" }), true);
  assert.equal(lifecycle.state.peers, 1);
  for (const type of ["source-changed", "published", "error", "hello", "chat"]) {
    assert.equal(lifecycle.receive({ type }), false, type);
  }

  // A join that finishes after the session was replaced paints nothing.
  const slow = harness({ paint: () => painted.push("late") });
  await slow.lifecycle.start({ role: "editor" });
  let release;
  slow.sessions[0].receiveJoin = () => new Promise((resolve) => { release = resolve; });
  slow.lifecycle.receive({ type: "doc-state" });
  slow.made[0].options.onSession(fakeSession());
  release();
  await tick();
  assert.ok(!painted.includes("late"));

  // A rejected start is reported, not thrown.
  session.failWith = new Error("join refused");
  lifecycle.receive({ type: "doc-state" });
  lifecycle.receive({ type: "doc-rows" });
  await tick();
  assert.deepEqual(failed, ["join refused", "join refused"]);
}

// Ctrl-S names where the work is, and reserves "saved" for the server. This
// browser's own storage is evictable and is one device, so an offline Ctrl-S
// says what will happen to the typing rather than calling it saved.
test("save status rejects a zero pending count with an explicit negative durable receipt", async () => {
  const { lifecycle } = harness();
  lifecycle.state.connected = true;
  lifecycle.state.persistence = { pending: 1, local: true, localPending: 0, localError: "", joined: true };
  assert.equal(lifecycle.report(), "", "work without durable coverage is not reported as saved");
  lifecycle.state.persistence = { pending: 0, local: true, localPending: 0, localError: "", joined: false };
  assert.equal(lifecycle.report(), "", "a connected socket is not a completed join");
  lifecycle.state.persistence.joined = true;
  assert.equal(lifecycle.report(), "Saved on the server.", "the legacy adapter can omit the durable flag");
  lifecycle.state.persistence.serverDurable = false;
  assert.equal(lifecycle.report(), "", "a zero pending count does not override an explicit lack of durability");
  lifecycle.state.persistence.serverDurable = true;
  assert.equal(lifecycle.report(), "Saved on the server.");
  lifecycle.state.connected = false;
  const offline = lifecycle.report();
  assert.match(offline, /^Offline. Everything typed so far has already reached the server./);
  lifecycle.state.persistence.pending = 2;
  const pending = lifecycle.report();
  assert.match(pending, /in this browser only/, "work the server has not seen is not called saved");
  assert.doesNotMatch(offline + pending, /saved/i, "the word is the server's");
  lifecycle.state.persistence.local = false;
  assert.equal(lifecycle.report(), "", "nothing is stored anywhere to talk about");
  // A local write that failed or is still in flight says so through its own failure.
  lifecycle.state.persistence = { pending: 0, local: true, localPending: 0, localError: "quota exceeded", joined: true };
  assert.equal(lifecycle.report(), "");
  lifecycle.state.persistence = { pending: 0, local: true, localPending: 1, localError: "", joined: true };
  assert.equal(lifecycle.report(), "");
});

// Closing the page is held only while work has reached neither the server nor
// this browser, and only for someone who can have such work.
{
  const { lifecycle } = harness();
  assert.equal(lifecycle.atRisk, false);
  lifecycle.state.persistence = { pending: 1, local: false, localPending: 0, localError: "", joined: false };
  assert.equal(lifecycle.atRisk, false, "a reader has no work to lose");
  lifecycle.state.mayEdit = true;
  assert.equal(lifecycle.atRisk, true);
  lifecycle.state.persistence.local = true;
  assert.equal(lifecycle.atRisk, false, "this browser has it");
  lifecycle.state.persistence.localPending = 1;
  assert.equal(lifecycle.atRisk, true, "the previous local copy does not cover a debounced edit");
  lifecycle.state.persistence.localPending = 0;
  lifecycle.state.persistence.localError = "quota";
  assert.equal(lifecycle.atRisk, true, "a failed local write leaves it nowhere");
}

// The document has answered.
{
  const { lifecycle } = harness();
  assert.equal(lifecycle.state.settled, false);
  lifecycle.settle();
  assert.equal(lifecycle.state.settled, true);
}

console.log("opening-sequence: role order, room events, session frames, reports and risk passed");

test("a newer opening installs its session once even when an older module load finishes late", async () => {
  let resolveFirst;
  let loads = 0;
  const installed = [];
  const { lifecycle, made } = harness({
    loadCollab: () => ++loads === 1
      ? new Promise(resolve => { resolveFirst = resolve; })
      : Promise.resolve({ fake: true }),
    onSession: session => installed.push(session),
  });
  const old = lifecycle.start({ role: "editor" });
  await lifecycle.start({ role: "owner" });
  resolveFirst({ fake: true });
  await old;
  assert.equal(made.length, 1);
  assert.deepEqual(installed, [lifecycle.session]);
  await lifecycle.close();
});
