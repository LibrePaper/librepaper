import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

// Replace only the dynamic package boundary: exercise the production adapter.
async function adapter(mock) {
  globalThis.__texyonMock = mock;
  let source = await readFile(new URL("../../src/lib/latex/texyon.js", import.meta.url), "utf8");
  source = source.replace('import("@texyon/wasm")', 'Promise.resolve(globalThis.__texyonMock)');
  source = source.replace('"../completion/paths.js"', JSON.stringify(new URL("../../src/lib/completion/paths.js", import.meta.url).href));
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${Math.random()}`);
}
const result = (extra = {}) => ({ outcome: "spotless", provisional: false, tailPending: false,
  preview: { pages: [{ version: 1 }], diagnostics: [], log: ["transcript"] }, ...extra });

test("full export rebases nested sources and uses final diagnostics", async () => {
  let files;
  let options;
  const final = result({ outcome: "errors", preview: { pages: [], log: ["final"], diagnostics: [{ path: "../refs.tex", line: 4, severity: "error" }] } });
  const api = await adapter({ TexyonEngine: { create: async (opts) => {
    options = opts;
    return { compile: async (input) => { files = input; return result(); }, exportPdf: async () => ({ pdf: new Uint8Array([1]), result: final }) };
  } } });
  const tree = { main: "paper/main.tex", texts: { "paper/main.tex": "main", "refs.tex": "refs", "paper/main.bbl": "bbl" }, assets: { "figure.pdf": new Uint8Array([2]) } };
  const output = await api.compile(tree, { project: "one" });
  assert.equal(options.primary, "main.tex");
  assert.equal(files["main.tex"], "main");
  assert.ok(files["../refs.tex"] instanceof Uint8Array);
  assert.equal(files["main.bbl"], "bbl");
  assert.equal(output.pdf, null);
  assert.equal(output.ok, false);
  assert.equal(output.diagnostics[0].file, "refs.tex");
  assert.equal(output.log, "final");
  assert.equal("texyonPages" in output, false);
});

test("preview returns pages without exporting and suppresses stale tail", async () => {
  let exports = 0;
  let tails = 0;
  const api = await adapter({ TexyonEngine: { create: async () => ({ compile: async () => result({ tailPending: true }),
    exportPdf: async () => { exports++; }, continueTail: async () => { tails++; return null; }, cancel: async () => {}, close: async () => {} }) } });
  const output = await api.compile({ main: "main.tex", texts: { "main.tex": "x" } }, { project: "one", texyonPreview: { viewport: [0, 1], onTail() { assert.fail("stale tail"); } } });
  assert.equal(output.texyonPages.length, 1);
  assert.equal(exports, 0);
  await api.cancel();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(tails, 0);
});

test("failed engine initialization can be retried", async () => {
  let attempts = 0;
  const api = await adapter({ TexyonEngine: { create: async () => {
    if (++attempts === 1) throw new Error("startup failed");
    return { compile: async () => result(), exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }) };
  } } });
  const tree = { main: "main.tex", texts: { "main.tex": "x" } };
  await assert.rejects(api.compile(tree, { project: "one" }), /startup failed/);
  assert.equal((await api.compile(tree, { project: "one" })).ok, true);
  assert.equal(attempts, 2);
});

test("bundle failure wakes a provisional compile", async () => {
  let calls = 0;
  const api = await adapter({ TexyonEngine: { create: async (options) => ({
    compile: async () => {
      if (++calls === 1) {
        setTimeout(() => options.onLog({ level: "error", message: "could not load the bundle index from test, only the pack is available" }), 0);
        return result({ provisional: true });
      }
      return result();
    },
    exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }),
  }) } });
  const output = await api.compile({ main: "main.tex", texts: { "main.tex": "x" } }, { project: "one" });
  assert.equal(output.ok, true);
  assert.equal(calls, 2);
});
