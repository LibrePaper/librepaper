import test from "node:test";
import assert from "node:assert/strict";
import {
  WINDOW_HASH_PREFIX, windowIdFromHash, newWindowId, channelName, windowUrl, openEditorLink, openPreviewSession, openWindowLink,
} from "../../src/lib/reader/preview-window.js";

// An in-memory BroadcastChannel: same-named channels hear each other but not
// themselves, and delivery is a microtask, so one tick drains a whole exchange.
const channels = new Map();

class FakeChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.closed = false;
    if (!channels.has(name)) channels.set(name, new Set());
    channels.get(name).add(this);
  }

  postMessage(data) {
    for (const peer of channels.get(this.name) ?? []) {
      if (peer === this) continue;
      queueMicrotask(() => {
        if (!peer.closed && peer.onmessage) peer.onmessage({ data: structuredClone(data) });
      });
    }
  }

  close() {
    this.closed = true;
    channels.get(this.name)?.delete(this);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const ID = "abcdefgh12345678";

test("windowIdFromHash reads only a well-formed window hash", () => {
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}${ID}`), ID);
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}abc_-DEF12`), "abc_-DEF12");
  assert.equal(windowIdFromHash(`#preview-window-${"x".repeat(64)}`), "x".repeat(64));
  assert.equal(windowIdFromHash(""), null);
  assert.equal(windowIdFromHash("#other-abcdefgh"), null);
  assert.equal(windowIdFromHash(`#preview-window-${ID}`.replace("#preview", "#previews")), null);
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}short`), null);
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}${"x".repeat(65)}`), null);
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}bad.chars.here`), null);
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}has space`), null);
  assert.equal(windowIdFromHash(null), null);
  assert.equal(windowIdFromHash(undefined), null);
});

test("newWindowId makes long random lowercase ids", () => {
  const first = newWindowId();
  assert.match(first, /^[a-z0-9]{16,}$/);
  assert.notEqual(first, newWindowId());
  assert.equal(windowIdFromHash(`${WINDOW_HASH_PREFIX}${first}`), first);
});

test("channelName and windowUrl", () => {
  assert.equal(channelName(ID), `librepaper-preview-window:${ID}`);
  assert.equal(windowUrl({ pathname: "/p/doc", search: "?v=2" }, ID), `/p/doc?v=2${WINDOW_HASH_PREFIX}${ID}`);
  assert.equal(windowUrl({ pathname: "/p/doc", search: "" }, ID), `/p/doc${WINDOW_HASH_PREFIX}${ID}`);
});

test("editor and window relay messages both ways", async () => {
  const id = "round-trip-id";
  const seen = { hello: 0, load: 0, bye: 0, frames: [], sources: [], tells: [], closes: 0, focus: 0 };
  const editor = openEditorLink({
    id,
    Channel: FakeChannel,
    onHello: () => seen.hello++,
    onLoad: () => seen.load++,
    onFrameMessage: (message) => seen.frames.push(message),
    onBye: () => seen.bye++,
  });
  const win = openWindowLink({
    id,
    Channel: FakeChannel,
    onSource: (source) => seen.sources.push(source),
    onTell: (message) => seen.tells.push(message),
    onClose: () => seen.closes++,
    onFocus: () => seen.focus++,
  });

  win.hello();
  await tick();
  assert.equal(seen.hello, 1);

  editor.source({ src: "/doc/main.pdf", docsOrigin: "https://docs.example", title: "Paper" });
  await tick();
  assert.deepEqual(seen.sources, [{ src: "/doc/main.pdf", docsOrigin: "https://docs.example", title: "Paper" }]);

  editor.tell({ type: "viewer-scale", mode: "page-fit" });
  await tick();
  assert.deepEqual(seen.tells, [{ type: "viewer-scale", mode: "page-fit" }]);

  win.frame({ type: "viewer-state", drawn: true, page: 2 });
  await tick();
  assert.deepEqual(seen.frames, [{ type: "viewer-state", drawn: true, page: 2 }]);

  win.load();
  win.bye();
  editor.close();
  editor.focus();
  await tick();
  assert.equal(seen.load, 1);
  assert.equal(seen.bye, 1);
  assert.equal(seen.closes, 1);
  assert.equal(seen.focus, 1);

  editor.dispose();
  win.dispose();
});

test("source title defaults to empty and null sources are accepted", async () => {
  const id = "title-default-id";
  const sources = [];
  const editor = openEditorLink({ id, Channel: FakeChannel });
  openWindowLink({ id, Channel: FakeChannel, onSource: (source) => sources.push(source) });
  editor.source({ src: null, docsOrigin: null });
  await tick();
  assert.deepEqual(sources, [{ src: null, docsOrigin: null, title: "" }]);
});

test("malformed messages are ignored", async () => {
  const id = "malformed-id-1";
  const seen = { hello: 0, frames: [], sources: [], tells: [] };
  const editor = openEditorLink({
    id,
    Channel: FakeChannel,
    onHello: () => seen.hello++,
    onFrameMessage: (message) => seen.frames.push(message),
  });
  const win = openWindowLink({
    id,
    Channel: FakeChannel,
    onSource: (source) => seen.sources.push(source),
    onTell: (message) => seen.tells.push(message),
  });
  // A raw sender stands in for anything else that can reach the channel.
  const raw = new FakeChannel(channelName(id));
  for (const data of [null, "hello", [1], { kind: "unknown" }, { kind: "frame" }, { kind: "frame", message: "x" }, { kind: "frame", message: null }]) {
    raw.postMessage(data);
  }
  for (const data of [null, { kind: "source", src: "/a", docsOrigin: {} }, { kind: "tell", message: null }, { kind: "tell" }]) {
    raw.postMessage(data);
  }
  await tick();
  assert.equal(seen.hello, 0);
  assert.deepEqual(seen.frames, []);
  assert.deepEqual(seen.sources, []);
  assert.deepEqual(seen.tells, []);

  raw.postMessage({ kind: "source", src: 5, docsOrigin: null });
  raw.postMessage({ kind: "source", src: "/a", docsOrigin: 3 });
  raw.postMessage({ kind: "source" });
  raw.postMessage({ kind: "tell", message: 1 });
  raw.postMessage({ kind: "load" });
  await tick();
  assert.deepEqual(seen.sources, []);
  assert.deepEqual(seen.tells, []);
  assert.equal(seen.hello, 0);

  // A well-formed message still gets through after the junk.
  win.hello();
  win.frame("not an object");
  win.frame({ type: "ready" });
  await tick();
  assert.equal(seen.hello, 1);
  assert.deepEqual(seen.frames, [{ type: "ready" }]);

  raw.close();
  editor.dispose();
  win.dispose();
});

test("missing BroadcastChannel gives inert links of the same shape", () => {
  const editor = openEditorLink({ id: ID, Channel: null, onHello: () => assert.fail("no channel") });
  const win = openWindowLink({ id: ID, Channel: null, onSource: () => assert.fail("no channel") });
  for (const link of [editor, win]) {
    assert.equal(typeof link.dispose, "function");
  }
  editor.tell({ type: "x" });
  editor.source({ src: "/a", docsOrigin: null, title: "t" });
  editor.close();
  editor.focus();
  win.hello();
  win.frame({ type: "x" });
  win.load();
  win.bye();
  editor.dispose();
  win.dispose();
});

test("dispose stops delivery in both directions and closes the channel", async () => {
  const id = "dispose-id-123";
  const seen = { hello: 0, sources: [], tells: [] };
  const editor = openEditorLink({ id, Channel: FakeChannel, onHello: () => seen.hello++ });
  const win = openWindowLink({
    id,
    Channel: FakeChannel,
    onSource: (source) => seen.sources.push(source),
    onTell: (message) => seen.tells.push(message),
  });

  editor.dispose();
  win.hello();
  editor.tell({ type: "viewer-scale", mode: "auto" });
  await tick();
  assert.equal(seen.hello, 0);
  assert.deepEqual(seen.tells, []);
  assert.equal(channels.get(channelName(id))?.size, 1, "only the window's channel stays open");

  // Calls after dispose are no-ops: nothing is sent to the window either.
  editor.source({ src: "/a", docsOrigin: null, title: "t" });
  await tick();
  assert.deepEqual(seen.sources, []);

  win.dispose();
  editor.tell({ type: "viewer-scale", mode: "auto" });
  await tick();
  assert.deepEqual(seen.tells, []);
  assert.equal(channels.get(channelName(id))?.size ?? 0, 0);
});

test("a detached preview reuses its window and restores layout when the window leaves", async () => {
  const received = [];
  let source = { src: "/old", docsOrigin: null, title: "Paper" };
  let id;
  const session = openPreviewSession({
    host: {
      location: { pathname: "/paper", search: "?v=2" },
      open(url) {
        assert.match(url, /^\/paper\?v=2#preview-window-/);
        id = windowIdFromHash(url.slice(url.indexOf("#")));
        return { focus: () => received.push("browser focus") };
      },
    },
    desktop: false,
    layout: "split",
    source: () => source,
    onLoad: () => received.push("load"),
    onFrameMessage: (message) => received.push(message),
    onReturn: (layout) => received.push(layout),
    Channel: FakeChannel,
  });
  const win = openWindowLink({
    id,
    onSource: (next) => received.push(next),
    onFocus: () => received.push("channel focus"),
    onClose: () => assert.fail("the window already left"),
    Channel: FakeChannel,
  });

  source = { ...source, src: "/new" };
  win.hello();
  win.load();
  win.frame({ type: "ready" });
  session.focus();
  await tick();
  assert.deepEqual(received, ["browser focus", "load", { type: "ready" }, "channel focus", source]);

  win.bye();
  await tick();
  session.returnToReader();
  session.dispose();
  assert.deepEqual(received.slice(5), ["split"]);
  assert.equal(channels.get(channelName(id))?.size, 1);
  win.dispose();
});

test("a desktop popup can return no handle, and teardown closes it only once", async () => {
  let id;
  let closes = 0;
  const options = {
    host: {
      location: { pathname: "/paper", search: "" },
      open(url) {
        id = windowIdFromHash(url.slice(url.indexOf("#")));
        return null;
      },
    },
    layout: "preview",
    source: () => ({ src: "/paper", docsOrigin: null }),
    onReturn: () => assert.fail("the reader is leaving"),
    Channel: FakeChannel,
  };
  assert.equal(openPreviewSession({ ...options, desktop: false }), null);
  assert.equal(channels.get(channelName(id))?.size, 0);
  const session = openPreviewSession({ ...options, desktop: true });
  const win = openWindowLink({ id, onClose: () => closes++, Channel: FakeChannel });

  session.requestClose();
  session.dispose();
  session.dispose();
  await tick();
  assert.equal(closes, 1);
  assert.equal(channels.get(channelName(id))?.size, 1);
  win.dispose();
});

test("returning to the reader closes the preview and restores its prior layout once", async () => {
  let id;
  let closes = 0;
  const layouts = [];
  const session = openPreviewSession({
    host: {
      location: { pathname: "/paper", search: "" },
      open(url) {
        id = windowIdFromHash(url.slice(url.indexOf("#")));
        return {};
      },
    },
    desktop: false,
    layout: "split",
    source: () => ({ src: "/paper", docsOrigin: null }),
    onReturn: (layout) => layouts.push(layout),
    Channel: FakeChannel,
  });
  const win = openWindowLink({ id, onClose: () => closes++, Channel: FakeChannel });

  session.returnToReader();
  session.returnToReader();
  session.dispose();
  await tick();
  assert.equal(closes, 1);
  assert.deepEqual(layouts, ["split"]);
  assert.equal(channels.get(channelName(id))?.size, 1);
  win.dispose();
});
