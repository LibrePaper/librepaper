// Exercise the controller queue with the compiler boundary replaced, keeping
// WASM and network loading out of these routing assertions.
import assert from "node:assert/strict";
import * as latex from "../../src/lib/latex.js";

const tree = { main: "main.tex", texts: { "main.tex": "hello" }, assets: {} };
const calls = [];
let release;
let cancelled = 0;
const pages = [{ page: 1 }];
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
await Promise.resolve();
await Promise.resolve();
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
await Promise.resolve();
await Promise.resolve();
const manual = latex.compile(tree, { manual: true, texyonPreview: preview });
const tail = latex.compile(tree, { texyonPreview: preview });
unblock();
await Promise.all([blocker, manual, tail]);
assert.equal(calls.at(-1).options.texyonPreview, undefined);
latex.configure({ project: "routing", settings: { engine: "pdflatex" } });
await Promise.resolve();
assert.ok(cancelled > 0);
latex._testing.reset();
