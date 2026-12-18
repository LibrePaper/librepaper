import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

// Replace only the dynamic package boundary: exercise the production adapter.
async function adapter(mock) {
  globalThis.__texyonMock = mock;
  globalThis.LIBREPAPER_MODULES = { texyon: "mock:wasm", "texyon-pack.tar.gz": "mock:pack" };
  let source = await readFile(new URL("../../src/lib/latex/texyon.js", import.meta.url), "utf8");
  source = source.replace('"../paraglide/messages.js"', JSON.stringify(new URL("../../src/lib/paraglide/messages.js", import.meta.url).href));
  source = source.replace('import { verifiedModuleBytes } from "../renderer-wasm.js";', 'const verifiedModuleBytes = async (url) => { if (!["mock:wasm", "mock:pack"].includes(url)) throw new Error("unexpected module URL"); return new Uint8Array([1]).buffer; };');
  source = source.replace('import("@texyon/wasm").then', 'Promise.resolve(globalThis.__texyonMock).then');
  source = source.replace('"../completion/paths.js"', JSON.stringify(new URL("../../src/lib/completion/paths.js", import.meta.url).href));
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${Math.random()}`);
}
const result = (extra = {}) => ({ outcome: "spotless", provisional: false, tailPending: false,
  preview: { pages: [{ version: 1 }], diagnostics: [], log: ["transcript"] }, ...extra });

test("a background entry build cannot search the visible preview's source map", async () => {
  let searches = 0;
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async () => result(),
    exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }),
    forwardSearch: async () => { searches++; return { rect: { pageIndex: 0, hBp: 1, vBp: 2 } }; },
    backwardSearch: async () => { searches++; return { path: "main.tex", line: 1 }; },
    close: async () => {},
  }) } });
  const shown = { main: "shown/main.tex", texts: {} };
  const preview = { viewport: [0, 1] };
  await api.compile(shown, { texyonPreview: preview });
  assert.ok(await api.backwardSearch({ page: 1, x: 1, y: 2 }));
  await api.compile({ main: "other/main.tex", texts: {} });
  assert.equal(await api.backwardSearch({ page: 1, x: 1, y: 2 }), null);
  assert.equal(await api.forwardSearch("shown/main.tex", 1), null);
  assert.equal(searches, 1);
  await api.compile(shown, { texyonPreview: preview });
  assert.ok(await api.forwardSearch("shown/main.tex", 1));
});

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
  assert.equal(output.diagnostics[0].column, 1);
  assert.equal(output.diagnostics[0].end_line, 4);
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

test("search rebases nested sources and converts page indices", async () => {
  const calls = [];
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async () => result(),
    forwardSearch: async (...args) => { calls.push(args); return { rect: { pageIndex: 2, hBp: 10, vBp: 20 } }; },
    backwardSearch: async (...args) => { calls.push(args); return { path: "../chapter.tex", line: 7 }; },
  }) } });
  await api.compile({ main: "paper/main.tex", texts: {} }, { texyonPreview: { viewport: [0, 1] } });
  assert.deepEqual(await api.forwardSearch("chapter.tex", 7), { page: 3, x: 10, y: 20 });
  assert.deepEqual(await api.backwardSearch({ page: 3, x: 10, y: 20 }), { path: "chapter.tex", line: 7 });
  assert.deepEqual(calls, [["../chapter.tex", 7], [2, 10, 20]]);
});

test("live preview reruns requested references without exporting", async () => {
  const viewports = [];
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async (_files, viewport) => {
      viewports.push(viewport);
      return viewports.length === 1
        ? result({ preview: { pages: [], diagnostics: [], log: ["Citation(s) may have changed. Rerun to get citations correct"] } })
        : result();
    },
    exportPdf: async () => assert.fail("preview must not export"),
  }) } });
  const output = await api.compile({ main: "main.tex", texts: {} }, { texyonPreview: { viewport: [0, 1] } });
  assert.deepEqual(viewports, [[0, 1], undefined]);
  assert.equal(output.log, "transcript");
});

test("live reference reruns are bounded and skip errors", async () => {
  for (const outcome of ["spotless", "errors"]) {
    let calls = 0;
    const api = await adapter({ TexyonEngine: { create: async () => ({
      compile: async () => { calls++; return result({ outcome, preview: { pages: [], diagnostics: [], log: ["Label(s) may have changed. Rerun to get cross-references right"] } }); },
    }) } });
    await api.compile({ main: "main.tex", texts: {} }, { texyonPreview: { viewport: [0, 1] } });
    assert.equal(calls, outcome === "errors" ? 1 : 3);
  }
});

test("final tail resolves references before publication", async () => {
  let calls = 0;
  let published;
  const done = new Promise((resolve) => { published = resolve; });
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async () => ++calls === 1 ? result({ tailPending: true }) : result(),
    continueTail: async () => result({ preview: { pages: [], diagnostics: [], log: ["Citation(s) may have changed. Rerun to get citations correct"] } }),
  }) } });
  await api.compile({ main: "main.tex", texts: {} }, { texyonPreview: { viewport: [0, 1], onTail: published } });
  assert.deepEqual(await done, [{ version: 1 }]);
  assert.equal(calls, 2);
});

test("full exports let the pending preview finish and publish tail errors", async () => {
  let published;
  const done = new Promise(resolve => { published = resolve; });
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async (_files, viewport) => result({ tailPending: !!viewport }),
    continueTail: async () => result({ outcome: "errors", preview: { pages: [], log: ["bad tail"], diagnostics: [{ severity: "error", path: "chapter.tex", line: 9, message: "bad tail" }] } }),
    exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }),
  }) } });
  const tree = { main: "paper/main.tex", texts: {} };
  await api.compile(tree, { texyonPreview: { viewport: [0, 1], onTail: (_pages, status) => published(status) } });
  await api.compile(tree);
  const status = await done;
  assert.equal(status.ok, false);
  assert.equal(status.diagnostics[0].file, "paper/chapter.tex");
  assert.equal(status.log, "bad tail");
});

test("background worker failures reach the preview", async () => {
  let published;
  const done = new Promise(resolve => { published = resolve; });
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async () => result({ tailPending: true }),
    continueTail: async () => { throw new Error("worker crashed"); },
  }) } });
  await api.compile({ main: "main.tex", texts: {} }, { texyonPreview: { viewport: [0, 1], onTail: (_pages, status) => published(status) } });
  const status = await done;
  assert.equal(status.ok, false);
  assert.match(status.diagnostics[0].message, /worker crashed/);
});

test("unchanged parent resources retain binary identity and removed resources are forgotten", async () => {
  const resources = [];
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async files => { resources.push(files["../refs.tex"]); return result(); },
    exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }),
  }) } });
  const tree = { main: "paper/main.tex", texts: { "paper/main.tex": "a", "refs.tex": "same" } };
  await api.compile(tree);
  await api.compile({ ...tree, texts: { ...tree.texts, "paper/main.tex": "b" } });
  assert.equal(resources[0], resources[1]);
  await api.compile({ ...tree, texts: { "paper/main.tex": "c" } });
  await api.compile(tree);
  assert.notEqual(resources[0], resources[3]);
});

test("a cancelled export waiting for the tail cannot take over a newer preview", async () => {
  let finishTail;
  let tailStarted;
  const started = new Promise(resolve => { tailStarted = resolve; });
  let calls = 0;
  const api = await adapter({ TexyonEngine: { create: async () => ({
    compile: async (_files, viewport) => { calls++; return result({ tailPending: !!viewport }); },
    continueTail: async () => { tailStarted(); return new Promise(resolve => { finishTail = resolve; }); },
    cancel: async () => {}, close: async () => {},
    exportPdf: async () => assert.fail("cancelled export must not run"),
  }) } });
  const tree = { main: "main.tex", texts: {} };
  await api.compile(tree, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  await started;
  const waiting = api.compile(tree);
  const rejected = assert.rejects(waiting, { name: "Superseded" });
  await api.cancel();
  await api.compile(tree, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  finishTail(result());
  await rejected;
  assert.equal(calls, 2);
  await api.cancel();
});

test("a stalled background tail times out, retires and permits a fresh export", async () => {
  let created = 0, terminated = 0;
  let report;
  const reported = new Promise(resolve => { report = resolve; });
  const api = await adapter({ TexyonEngine: { create: async (options) => {
    created++;
    options.onWorker({ terminate() { terminated++; } });
    return {
      compile: async (_files, viewport) => result({ tailPending: !!viewport }),
      continueTail: async () => new Promise(() => {}),
      exportPdf: async () => ({ pdf: new Uint8Array([1]), result: result() }),
      cancel: async () => {}, close: async () => {},
    };
  } } });
  const tree = { main: "main.tex", texts: {} };
  await api.compile(tree, { timeoutMs: 45, texyonPreview: { viewport: [0, 1], onTail: (_pages, status) => report(status) } });
  const waiting = assert.rejects(api.compile(tree), { name: "WorkerTimeout" });
  const failure = await reported;
  assert.equal(failure.ok, false);
  assert.ok(failure.log);
  await waiting;
  const exported = await api.compile(tree);
  assert.equal(exported.ok, true);
  assert.equal(created, 2);
  assert.equal(terminated, 1);
});
