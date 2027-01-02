import assert from "node:assert/strict";
import { createFrameMessageReceiver, validateFrameMessage } from "../../src/lib/frame-messages.js";

const accepted = (message) => validateFrameMessage({ librepaper: true, ...message });
const rejected = (message) => assert.equal(accepted(message), null, JSON.stringify(message).slice(0, 180));

// Shapes emitted by the document agent and PDF viewer are accepted and
// normalized to the small vocabulary the app consumes.
assert.deepEqual(accepted({ type: "ready", text: "A paragraph." }), { type: "ready", text: "A paragraph." });
assert.deepEqual(accepted({ type: "selection", selector: { exact: "selected text", prefix: "before", suffix: "after", position: 12, extra: "discard me" } }), {
  type: "selection", selector: { exact: "selected text", prefix: "before", suffix: "after", position: 12 },
});
assert.deepEqual(accepted({ type: "selection", selector: { exact: "selected text", prefix: "before", suffix: "after", position: 12 }, rect: { top: 0, left: 2, right: 4, bottom: 6 } }), {
  type: "selection", selector: { exact: "selected text", prefix: "before", suffix: "after", position: 12 }, rect: { top: 0, left: 2, right: 4, bottom: 6 },
});
assert.deepEqual(accepted({ type: "selection", selector: null }), { type: "selection", selector: null });
// A source hint is kept when well formed, and dropped alone when it is not:
// the selection it came with is still delivered.
const hinted = { exact: "selected text", prefix: "", suffix: "", position: 3 };
assert.deepEqual(accepted({ type: "selection", selector: { ...hinted, hint: { path: "paper/main.tex", from_line: 4, to_line: 9, extra: 1 } } }), {
  type: "selection", selector: { ...hinted, hint: { path: "paper/main.tex", from_line: 4, to_line: 9 } },
});
assert.deepEqual(accepted({ type: "selection", selector: { ...hinted, hint: { path: "a.md", from_line: 1, to_line: 1 } } }), {
  type: "selection", selector: { ...hinted, hint: { path: "a.md", from_line: 1, to_line: 1 } },
});
for (const hint of [
  null, "a.md", { path: "", from_line: 1, to_line: 2 }, { path: 7, from_line: 1, to_line: 2 },
  { path: "a.md", from_line: 0, to_line: 2 }, { path: "a.md", from_line: 1.5, to_line: 2 },
  { path: "a.md", from_line: 3, to_line: 2 }, { path: "a.md", from_line: 1 },
  { path: "x".repeat(1025), from_line: 1, to_line: 2 },
]) {
  assert.deepEqual(accepted({ type: "selection", selector: { ...hinted, hint } }), {
    type: "selection", selector: hinted,
  }, JSON.stringify(hint).slice(0, 80));
}
// The copy of repeated words is kept when both fields are present and in
// range, and dropped alone otherwise, keeping the lines of the hint.
const copied = { path: "a.md", from_line: 2, to_line: 2 };
assert.deepEqual(accepted({ type: "selection", selector: { ...hinted, hint: { ...copied, occurrence: 1, count: 2 } } }), {
  type: "selection", selector: { ...hinted, hint: { ...copied, occurrence: 1, count: 2 } },
});
for (const extra of [
  { occurrence: 1 }, { count: 2 }, { occurrence: 2, count: 2 }, { occurrence: -1, count: 2 },
  { occurrence: 0, count: 1001 }, { occurrence: 0.5, count: 2 }, { occurrence: "1", count: 2 },
]) {
  assert.deepEqual(accepted({ type: "selection", selector: { ...hinted, hint: { ...copied, ...extra } } }), {
    type: "selection", selector: { ...hinted, hint: copied },
  }, JSON.stringify(extra));
}
assert.deepEqual(accepted({ type: "caret", offset: 9, pdf: { page: 2, x: 0, y: 12 } }), { type: "caret", offset: 9, pdf: { page: 2, x: 0, y: 12 } });
assert.deepEqual(accepted({ type: "pdf-caret", pdf: { page: 1, x: 10, y: 20 } }), { type: "pdf-caret", pdf: { page: 1, x: 10, y: 20 } });
// A plain click carries the text offset under it, the PDF point, or both; a
// click with neither says nothing the reader can use.
assert.deepEqual(accepted({ type: "click", offset: 14, pdf: null }), { type: "click", offset: 14, pdf: null });
assert.deepEqual(accepted({ type: "click", pdf: { page: 2, x: 5, y: 6 }, junk: 1 }), { type: "click", offset: null, pdf: { page: 2, x: 5, y: 6 } });
assert.equal(accepted({ type: "click", offset: null, pdf: null }), null);
assert.equal(accepted({ type: "click" }), null);
assert.equal(accepted({ type: "click", offset: -3 }), null);
assert.equal(accepted({ type: "click", offset: 1.5 }), null);
assert.equal(accepted({ type: "click", offset: 3, pdf: { page: 1, x: NaN, y: 1 } }), null);
const viewerBase = { page: 3, pages: 12, sidebar: true, spread: false, invert: false, presenting: false, find: null };
assert.deepEqual(accepted({ type: "viewer-state", drawn: true, mode: "page-fit", scale: 1.25, ...viewerBase }), { type: "viewer-state", drawn: true, mode: "page-fit", scale: 1.25, ...viewerBase });
assert.deepEqual(accepted({ type: "viewer-state", drawn: false, mode: "1.5", scale: null, ...viewerBase, page: 0, pages: 0 }), { type: "viewer-state", drawn: false, mode: "1.5", scale: null, ...viewerBase, page: 0, pages: 0 });
assert.deepEqual(accepted({ type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: { current: 3, total: 17, extra: 1 }, junk: 1 }), { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: { current: 3, total: 17 } });
assert.deepEqual(accepted({ type: "viewer-find-open", junk: 1 }), { type: "viewer-find-open" });
assert.deepEqual(accepted({ type: "viewer-drawn", frameGeneration: 3 }), { type: "viewer-drawn", frameGeneration: 3 });
assert.equal(accepted({ type: "viewer-drawn", frameGeneration: 0 }), null);
for (const message of [
  { type: "annotate" }, { type: "disarm" }, { type: "unfocus" }, { type: "focus", id: "mark-1" },
  { type: "reading-position", start: 4 },
]) assert.ok(accepted(message), `${message.type} is an emitted frame message`);
assert.deepEqual(accepted({ type: "unfocus" }), { type: "unfocus" });
// A shortcut from the preview keeps its key and code, and its modifier flags
// are true only when sent as true. A missing code becomes "".
assert.deepEqual(accepted({ type: "shortcut", key: "k", code: "KeyK", ctrlKey: true, altKey: true }), {
  type: "shortcut", key: "k", code: "KeyK", ctrlKey: true, metaKey: false, altKey: true, shiftKey: false,
});
assert.deepEqual(accepted({ type: "shortcut", key: "J", ctrlKey: "yes", metaKey: true, altKey: 1, shiftKey: true, junk: 1 }), {
  type: "shortcut", key: "J", code: "", ctrlKey: false, metaKey: true, altKey: false, shiftKey: true,
});
// A reading position is a text offset, a PDF point, or both. An offset that
// is missing is null, and a PDF point that is invalid is dropped.
assert.deepEqual(accepted({ type: "reading-position", start: 4 }), { type: "reading-position", start: 4, pdf: null, moved: true });
assert.deepEqual(accepted({ type: "reading-position", start: null, pdf: { page: 1, x: 10, y: 20 } }), { type: "reading-position", start: null, pdf: { page: 1, x: 10, y: 20 }, moved: true });
assert.deepEqual(accepted({ type: "reading-position", start: 7, pdf: { page: 1, x: NaN, y: 2 } }), { type: "reading-position", start: 7, pdf: null, moved: true });
// An empty reply is still a reply: the reader settles its request with it.
assert.deepEqual(accepted({ type: "reading-position", start: null }), { type: "reading-position", start: null, pdf: null, moved: true });
assert.deepEqual(accepted({ type: "reading-position", start: null, pdf: { page: 1, x: NaN, y: 1 } }), { type: "reading-position", start: null, pdf: null, moved: true });
// `moved` is false only when sent as false; any other value counts as moved.
assert.deepEqual(accepted({ type: "reading-position", start: 4, moved: false }), { type: "reading-position", start: 4, pdf: null, moved: false });
assert.deepEqual(accepted({ type: "reading-position", start: 4, moved: 0 }), { type: "reading-position", start: 4, pdf: null, moved: true });
// Scroll reports pass through with their numbers. A non-finite or missing
// bottom is dropped from the result, not treated as a rejection.
assert.deepEqual(accepted({ type: "scroll", delta: 12, top: 340, bottom: 1200 }), { type: "scroll", delta: 12, top: 340, bottom: 1200 });
assert.deepEqual(accepted({ type: "scroll", delta: -4, top: -8, bottom: 900, junk: 1 }), { type: "scroll", delta: -4, top: -8, bottom: 900 });
assert.deepEqual(accepted({ type: "scroll", delta: 3, top: 0 }), { type: "scroll", delta: 3, top: 0 });
assert.deepEqual(accepted({ type: "scroll", delta: 3, top: 0, bottom: NaN }), { type: "scroll", delta: 3, top: 0 });
assert.deepEqual(accepted({ type: "scroll", delta: 3, top: 0, bottom: Infinity }), { type: "scroll", delta: 3, top: 0 });
assert.deepEqual(accepted({ type: "scroll", delta: 3, top: 0, bottom: "900" }), { type: "scroll", delta: 3, top: 0 });

// Reject malformed objects, privileged/unknown vocabulary, oversize strings,
// non-finite coordinates and unsafe integer offsets at the boundary.
for (const message of [
  null, {}, { type: "admin-command", action: "read-session" }, { type: "ready" },
  { type: "ready", text: "x".repeat(16_000_001) }, { type: "ready", text: 4 },
  { type: "selection", selector: { exact: "" } }, { type: "selection", selector: { exact: "x", position: 1.5 } },
  { type: "selection", selector: { exact: "x", prefix: "x".repeat(4097) } },
  { type: "selection", selector: { exact: "x", prefix: "", suffix: "" }, rect: { top: 0, left: 0, right: 1, bottom: Infinity } },
  { type: "caret", offset: Number.MAX_SAFE_INTEGER + 1 }, { type: "caret", offset: -1 },
  { type: "pdf-caret", pdf: { page: 1, x: NaN, y: 1 } },
  { type: "viewer-state", drawn: true, mode: "page-fit", scale: Infinity, ...viewerBase },
  { type: "viewer-state", drawn: "yes", mode: "page-fit", scale: 1, ...viewerBase },
  { type: "viewer-state", drawn: true, mode: "10.1", scale: 1, ...viewerBase },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1 },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, page: 1.5 },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, pages: 100_001 },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, sidebar: 1 },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: undefined },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: { current: 5, total: 4 } },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: { current: 1, total: 10_001 } },
  { type: "viewer-state", drawn: true, mode: "auto", scale: 1, ...viewerBase, find: { current: -1, total: 4 } },
  { type: "focus", id: "x".repeat(257) }, { type: "reading-position", start: 1.25 },
  { type: "reading-position", start: -1, pdf: null },
  { type: "scroll", top: 0 }, { type: "scroll", delta: "12", top: 0 }, { type: "scroll", delta: NaN, top: 0 },
  { type: "scroll", delta: 1, top: undefined }, { type: "scroll", delta: 1, top: 100_000_001 },
  { type: "scroll", delta: -100_000_001, top: 0 },
  { type: "shortcut", code: "KeyK", ctrlKey: true, altKey: true },
  { type: "shortcut", key: "", code: "KeyK", ctrlKey: true, altKey: true },
  { type: "shortcut", key: "k".repeat(33), code: "KeyK", ctrlKey: true, altKey: true },
  { type: "shortcut", key: 107, code: "KeyK", ctrlKey: true, altKey: true },
  { type: "shortcut", key: "k", code: 75, ctrlKey: true, altKey: true },
  { type: "shortcut", key: "k", code: "C".repeat(33), ctrlKey: true, altKey: true },
]) rejected(message);

// A long ready message costs more bucket units than a short one: ten 2 MB
// repaints exhaust the 32 unit budget although the message count stays low.
const weightedMessages = [];
const weightedWindow = {};
const weightedReceiver = createFrameMessageReceiver({
  getFrame: () => ({ contentWindow: weightedWindow }),
  getSrc: () => "https://docs.example/raw/weighted",
  getDocsOrigin: () => "https://docs.example",
  onmessage: (message) => weightedMessages.push(message),
  now: () => 0,
  setTimer: () => 1,
  clearTimer: () => {},
});
for (let i = 0; i < 11; i++) weightedReceiver.receive({
  source: weightedWindow, origin: "https://docs.example",
  data: { librepaper: true, type: "ready", text: "x".repeat(2_000_001) },
});
assert.equal(weightedMessages.length, 10, "ten 3-unit payloads consume 30 of 32 units, so the eleventh is queued");
weightedReceiver.dispose();

let time = 0;
let timerId = 0;
const timers = new Map();
function setTimer(callback, delay) {
  const id = ++timerId;
  timers.set(id, { callback, due: time + delay });
  return id;
}
function clearTimer(id) { timers.delete(id); }
function advance(ms) {
  const target = time + ms;
  while (true) {
    const next = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
    if (!next || next[1].due > target) break;
    timers.delete(next[0]);
    time = next[1].due;
    next[1].callback();
  }
  time = target;
}

// Mixed queues must share one correctly rescheduled timer. An expensive ready
// repaint initially needs eight seconds of tokens; an exhausted selection
// bucket is due in about 83ms; replacing the queued repaint with a one-unit
// update moves its own deadline to 500ms without delaying that selection.
let mixedTime = 0;
let mixedTimerId = 0;
const mixedTimers = new Map();
function setMixedTimer(callback, delay) {
  const id = ++mixedTimerId;
  mixedTimers.set(id, { callback, due: mixedTime + delay });
  return id;
}
function clearMixedTimer(id) { mixedTimers.delete(id); }
function advanceMixed(ms) {
  const target = mixedTime + ms;
  while (true) {
    const next = [...mixedTimers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
    if (!next || next[1].due > target) break;
    mixedTimers.delete(next[0]);
    mixedTime = next[1].due;
    next[1].callback();
  }
  mixedTime = target;
}
const mixedWindow = {};
const mixedOutput = [];
const mixedReceiver = createFrameMessageReceiver({
  getFrame: () => ({ contentWindow: mixedWindow }),
  getSrc: () => "https://docs.example/raw/mixed",
  getDocsOrigin: () => "https://docs.example",
  onmessage: (message) => mixedOutput.push(message),
  now: () => mixedTime,
  setTimer: setMixedTimer,
  clearTimer: clearMixedTimer,
});
const mixedEvent = (data) => mixedReceiver.receive({ source: mixedWindow, origin: "https://docs.example", data: { librepaper: true, ...data } });
const expensiveReady = "x".repeat(15_000_001);
mixedEvent({ type: "ready", text: expensiveReady });
mixedEvent({ type: "ready", text: expensiveReady });
const beforeMixedQueue = mixedOutput.length;
mixedEvent({ type: "ready", text: expensiveReady });
for (let i = 0; i < 48; i++) mixedEvent({ type: "selection", selector: { exact: `spent-${i}`, prefix: "", suffix: "" } });
mixedEvent({ type: "selection", selector: { exact: "eligible-in-83ms", prefix: "", suffix: "" } });
mixedEvent({ type: "ready", text: "eligible-in-500ms" });
advanceMixed(100);
assert.ok(mixedOutput.some((message) => message.selector?.exact === "eligible-in-83ms"));
assert.ok(!mixedOutput.some((message) => message.text === "eligible-in-500ms"));
advanceMixed(400);
assert.ok(mixedOutput.some((message) => message.text === "eligible-in-500ms"));
assert.ok(!mixedOutput.slice(beforeMixedQueue).some((message) => message.text === expensiveReady), "the smaller latest repaint replaced the queued expensive repaint");
mixedReceiver.dispose();

const frameWindow = {};
const frame = { contentWindow: frameWindow };
let src = "https://docs.example/raw/paper/?v=1";
const received = [];
const receiver = createFrameMessageReceiver({
  getFrame: () => frame,
  getSrc: () => src,
  getDocsOrigin: () => "https://docs.example",
  onmessage: (message) => received.push(message),
  now: () => time,
  setTimer,
  clearTimer,
});
const event = (data, source = frameWindow, origin = "https://docs.example") => receiver.receive({ data, source, origin });

// A known message is delivered only from the current frame at the trusted
// origin. Same-origin siblings, stale iframe windows and a wrong origin fail.
event({ librepaper: true, type: "ready", text: "first" });
assert.equal(received.length, 1);
event({ librepaper: true, type: "ready", text: "sibling" }, {});
event({ librepaper: true, type: "ready", text: "wrong origin" }, frameWindow, "https://evil.example");
event({ librepaper: true, type: "admin-command" });
assert.deepEqual(received.map((message) => message.text), ["first"]);

// The ready bucket is finite (32 units) and refills at 2 units/second. While
// exhausted, ready/selection retain the latest useful update and deliver it
// when a token becomes available, instead of losing the final repaint.
for (let i = 0; i < 31; i++) event({ librepaper: true, type: "ready", text: `burst-${i}` });
for (let i = 0; i < 48; i++) event({ librepaper: true, type: "selection", selector: { exact: `selection-${i}`, prefix: "", suffix: "" } });
const beforeQueue = received.length;
event({ librepaper: true, type: "ready", text: "queued-ready-1" });
event({ librepaper: true, type: "ready", text: "queued-ready-latest" });
event({ librepaper: true, type: "selection", selector: { exact: "queued-selection-1", prefix: "", suffix: "" } });
event({ librepaper: true, type: "selection", selector: { exact: "queued-selection-latest", prefix: "", suffix: "" } });
assert.equal(received.length, beforeQueue);
advance(500);
assert.ok(received.some((message) => message.text === "queued-ready-latest"));
assert.ok(received.some((message) => message.selector?.exact === "queued-selection-latest"));
assert.ok(!received.some((message) => message.text === "queued-ready-1" || message.selector?.exact === "queued-selection-1"));

// A new repaint that arrives after a token has refilled supersedes an older
// queued repaint and is delivered directly; the stale timer cannot follow it.
receiver.reset();
for (let i = 0; i < 32; i++) event({ librepaper: true, type: "ready", text: `fill-before-newer-${i}` });
event({ librepaper: true, type: "ready", text: "stale-queued" });
time += 500;
event({ librepaper: true, type: "ready", text: "newer-in-budget" });
assert.equal(received.at(-1).text, "newer-in-budget");
advance(500);
assert.ok(!received.some((message) => message.text === "stale-queued"));

// The iframe load hook cancels pending data without restoring spent tokens.
// A new small repaint after the same-URL reload waits for the normal refill.
receiver.reset();
for (let i = 0; i < 32; i++) event({ librepaper: true, type: "ready", text: `fill-before-frame-load-${i}` });
for (let i = 0; i < 48; i++) event({ librepaper: true, type: "selection", selector: { exact: `fill-selection-${i}`, prefix: "", suffix: "" } });
event({ librepaper: true, type: "ready", text: "stale-ready-before-frame-load" });
event({ librepaper: true, type: "selection", selector: { exact: "stale-selection-before-frame-load", prefix: "", suffix: "" } });
receiver.frameLoaded();
event({ librepaper: true, type: "ready", text: "fresh-ready-after-frame-load" });
assert.ok(!received.some((message) => message.text === "fresh-ready-after-frame-load"), "frameLoaded retains the depleted same-URL budget");
advance(500);
assert.ok(received.some((message) => message.text === "fresh-ready-after-frame-load"));
assert.ok(!received.some((message) => message.text === "stale-ready-before-frame-load" || message.selector?.exact === "stale-selection-before-frame-load"));

// A source URL change clears its old bucket and pending work. Explicit reset
// and dispose also cancel queued data so a previous document cannot publish
// into the next one.
receiver.reset();
for (let i = 0; i < 32; i++) event({ librepaper: true, type: "ready", text: `fill-before-reset-${i}` });
event({ librepaper: true, type: "ready", text: "stale-after-reset" });
src = "https://docs.example/raw/paper/?v=2";
event({ librepaper: true, type: "ready", text: "after-navigation-reset" });
assert.equal(received.at(-1).text, "after-navigation-reset");
for (let i = 0; i < 31; i++) event({ librepaper: true, type: "ready", text: `fill-before-explicit-reset-${i}` });
event({ librepaper: true, type: "ready", text: "stale-after-explicit-reset" });
receiver.reset();
event({ librepaper: true, type: "ready", text: "after-explicit-reset" });
assert.equal(received.at(-1).text, "after-explicit-reset");
for (let i = 0; i < 31; i++) event({ librepaper: true, type: "ready", text: `fill-before-dispose-${i}` });
event({ librepaper: true, type: "ready", text: "stale-after-dispose" });
receiver.dispose();
event({ librepaper: true, type: "ready", text: "after-dispose" });
advance(10_000);
assert.ok(!received.some((message) => message.text?.startsWith("stale-") || message.text === "after-dispose"));

console.log("frame-messages: schema boundaries, normalization, event authentication, rate limiting and refill passed");

// Render identity survives normalization for delayed preview navigation.
for (const message of [
  { type: "click", offset: 4 },
  { type: "caret", offset: 4 },
  { type: "pdf-caret", pdf: { page: 0, x: 10, y: 20 } },
]) {
  const normalized = accepted(message);
  assert.deepEqual(accepted({ ...message, frameGeneration: 12 }), { ...normalized, frameGeneration: 12 });
  for (const frameGeneration of [-1, 1.5, "12", Infinity]) {
    assert.deepEqual(accepted({ ...message, frameGeneration }), normalized);
  }
}
