// Exercise the controller queue with the compiler boundary replaced, keeping
// WASM and network loading out of these routing assertions.
import assert from "node:assert/strict";
import * as latex from "../../src/lib/latex.js";

const tree = { main: "main.tex", texts: { "main.tex": "hello" }, assets: {} };
const calls = [];
let release;
let cancelled = 0;
const pages = [{ page: 1 }];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
latex._testing.inject({
  texyon: {
    cancel() { cancelled += 1; },
    async compile(input, options) {
      calls.push({ input, options });
      if (calls.length === 1) await new Promise(resolve => { release = resolve; });
      return { ok: true, pdf: options.texyonPreview ? null : new Uint8Array([37]), texyonPages: pages, log: "", diagnostics: [] };
    },
  },
  fetch() { throw new Error("TeXyoN must not fetch the legacy release"); },
});
latex.configure({ project: "routing", settings: { engine: "texyon" } });
const preview = { viewport: [1, 2], onTail() {} };
const first = latex.compile(tree, { texyonPreview: preview });
// Let the lazy compiler boundary resolve and begin the first job.
await tick();
assert.equal(calls.length, 1);
assert.equal(calls[0].options.texyonPreview, preview);
assert.equal(calls[0].options.project, "routing");
const full = latex.compile(tree);
const mergedPreview = latex.compile(tree, { texyonPreview: preview });
release();
const initial = await first;
assert.equal(initial.texyonPages, pages);
const [fullResult, mergedResult] = await Promise.all([full, mergedPreview]);
assert.equal(calls.length, 2);
assert.equal(calls[1].options.texyonPreview, undefined);
assert.ok(fullResult.pdf);
assert.equal(fullResult, mergedResult);

// A queued manual build runs in full before a subsequent preview of the same tree.
let unblock;
latex._testing.inject({ texyon: { cancel() { cancelled += 1; }, async compile(input, options) {
  calls.push({ input, options });
  if (calls.length === 3) await new Promise(resolve => { unblock = resolve; });
  return { ok: true, pdf: options.texyonPreview ? null : new Uint8Array([37]), texyonPages: pages, diagnostics: [] };
} } });
const blocker = latex.compile(tree);
await tick();
const manual = latex.compile(tree, { manual: true, texyonPreview: preview });
const tail = latex.compile(tree, { texyonPreview: preview });
unblock();
const [, manualResult, tailResult] = await Promise.all([blocker, manual, tail]);
assert.equal(calls.length, 5);
assert.equal(calls[3].options.texyonPreview, undefined);
assert.equal(calls[4].options.texyonPreview, preview);
assert.deepEqual(manualResult.pdf, new Uint8Array([37]));
assert.equal(manualResult.compiledTree, tree);
assert.equal(tailResult.pdf, null);
assert.equal(tailResult.texyonPages, pages);
assert.equal(tailResult.compiledTree, tree);
assert.ok(tailResult.job.generation > manualResult.job.generation);
assert.equal(latex.status().lastResult.job.generation, tailResult.job.generation);
latex.configure({ project: "routing", settings: { engine: "pdflatex" } });
await Promise.resolve();
assert.ok(cancelled > 0);
latex._testing.reset();

// Exports queued behind a running job retain their entry and captured revision.
const captured = { main: "main.tex", texts: { "main.tex": "captured" }, assets: {} };
const edited = { ...captured, texts: { "main.tex": "edited" } };
const otherEntry = { main: "other.tex", texts: { "other.tex": "other entry" }, assets: {} };
let releaseQueue;
const queuedCalls = [];
latex.configure({ project: "captured-exports", settings: { engine: "texyon" } });
latex._testing.inject({ texyon: {
  cancel() {},
  async compile(input, options) {
    queuedCalls.push(input);
    if (queuedCalls.length === 1) await new Promise(resolve => { releaseQueue = resolve; });
    return { ok: true, pdf: options.texyonPreview ? null : new TextEncoder().encode(input.texts[input.main]), diagnostics: [] };
  },
} });
const queueBlocker = latex.compile(tree, { texyonPreview: preview });
await tick();
const capturedExport = latex.compile(captured);
const editedPreview = latex.compile(edited, { texyonPreview: preview });
const otherExport = latex.compile(otherEntry, { manual: true });
const latestPreview = latex.compile(tree, { texyonPreview: preview });
releaseQueue();
await queueBlocker;
const [capturedResult, editedResult, otherResult, latestResult] = await Promise.all([capturedExport, editedPreview, otherExport, latestPreview]);
assert.equal(new TextDecoder().decode(capturedResult.pdf), "captured");
assert.equal(capturedResult.compiledTree, captured);
assert.equal(editedResult.compiledTree, edited);
assert.equal(new TextDecoder().decode(otherResult.pdf), "other entry");
assert.equal(otherResult.compiledTree, otherEntry);
assert.equal(latestResult.compiledTree, tree);
assert.deepEqual(queuedCalls, [tree, captured, edited, otherEntry, tree]);
await tick();
queuedCalls.length = 0;
const cancelBlocker = latex.compile(tree, { texyonPreview: preview });
await tick();
const cancelCaptured = latex.compile(captured);
const cancelOther = latex.compile(otherEntry);
const cancelledQueue = Promise.all([cancelBlocker, cancelCaptured, cancelOther].map(promise =>
  assert.rejects(promise, { name: "Superseded" })));
latex.cancel();
releaseQueue();
await cancelledQueue;
latex._testing.reset();

// A stalled initialization must release the queue without waiting for cleanup.
let loadModule;
const stalledModule = new Promise(resolve => { loadModule = resolve; });
latex.configure({ project: "deadline", settings: { engine: "texyon" } });
latex._testing.inject({ texyon: stalledModule, deadlineMs: 15, stepMs: 15 });
const loadingTimeout = await latex.compile(tree);
assert.equal(loadingTimeout.ok, false);
assert.equal(loadingTimeout.failure.kind, "timeout");
let retired = 0;
loadModule({ cancel() { retired++; return new Promise(() => {}); } });
await tick();
assert.equal(retired, 1);

// The same deadline covers initialization, live compilation and full export.
let compiled = 0;
latex._testing.inject({ texyon: {
  cancel() { retired++; return new Promise(() => {}); },
  compile() {
    compiled++;
    if (compiled <= 2) return new Promise(() => {});
    return Promise.resolve({ ok: true, pdf: new Uint8Array([37]), diagnostics: [] });
  },
} });
const stalledPreview = latex.compile(tree, { texyonPreview: preview });
await tick();
const queuedExport = latex.compile(tree);
assert.equal((await stalledPreview).failure.kind, "timeout");
assert.equal((await queuedExport).failure.kind, "timeout");
assert.equal(retired, 3);
const retry = await latex.compile(tree);
assert.equal(retry.ok, true);
assert.ok(retry.pdf);
assert.equal(compiled, 3);
await tick();

// Only the completed job may replace its result with a background failure.
const beforeTail = latex.status().lastResult;
const tailFailure = { ok: false, diagnostics: [{ severity: "error", message: "Late-page error" }], log: "Late-page error" };
latex.acceptTexyonTail(retry.job.generation - 1, tailFailure);
assert.equal(latex.status().phase, "ready");
assert.equal(latex.status().lastResult, beforeTail);
latex.acceptTexyonTail(retry.job.generation, tailFailure);
assert.equal(latex.status().phase, "failed");
assert.equal(latex.status().lastResult.ok, false);
assert.deepEqual(latex.status().lastResult.diagnostics, tailFailure.diagnostics);
assert.equal(latex.status().lastResult.log, tailFailure.log);
assert.equal(latex.status().lastResult.job, retry.job);
const failedTail = latex.status().lastResult;
latex.acceptTexyonTail(retry.job.generation - 1, { ok: true, diagnostics: [], log: "" });
assert.equal(latex.status().phase, "failed");
assert.equal(latex.status().lastResult, failedTail);
latex._testing.reset();
