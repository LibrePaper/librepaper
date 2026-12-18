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

// Manual requests likewise dominate a queued preview.
let unblock;
latex._testing.inject({ texyon: { cancel() { cancelled += 1; }, async compile(input, options) {
  calls.push({ input, options });
  if (calls.length === 3) await new Promise(resolve => { unblock = resolve; });
  return { ok: true, pdf: new Uint8Array([37]), diagnostics: [] };
} } });
const blocker = latex.compile(tree);
await tick();
const manual = latex.compile(tree, { manual: true, texyonPreview: preview });
const tail = latex.compile(tree, { texyonPreview: preview });
unblock();
await Promise.all([blocker, manual, tail]);
assert.equal(calls.at(-1).options.texyonPreview, undefined);
latex.configure({ project: "routing", settings: { engine: "pdflatex" } });
await Promise.resolve();
assert.ok(cancelled > 0);
latex._testing.reset();

// A stalled initialization must release the queue without waiting for cleanup.
let loadModule;
const stalledModule = new Promise(resolve => { loadModule = resolve; });
latex._testing.inject({ texyon: stalledModule, deadlineMs: 15, stepMs: 15 });
latex.configure({ project: "deadline", settings: { engine: "texyon" } });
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
