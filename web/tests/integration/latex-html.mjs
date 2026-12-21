import { createHash } from "node:crypto";
import { _testing as releaseAuth } from "../../src/lib/latex/release-auth.js";
import assert from "node:assert/strict";
import { createHtmlCompiler, logDiagnostics } from "../../src/lib/latex/html.js";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
// The pinned release: `release.json` in the release directory, every path relative to it.
const release = {
  format: 2,
  id: "r1", engines: { latexml: { worker: "latexml.worker.js", files: ["latexml.worker.js"] } },
  bundles: { index: "bundles/bundles.json", sha256: "a".repeat(64) },
  files: {
    "bundles/bundles.json": { url: "bundles/bundles.json", sha256: "a".repeat(64), size: 2 },
    "latexml.worker.js": { url: "latexml.worker.js", sha256: "b".repeat(64), size: 1 },
  },
};
function harness(options = {}) {
  const instances = [], reads = [], verified = [];
  const compiler = createHtmlCompiler({
    deadline: options.deadline ?? 1000,
    request: async (url) => { reads.push(String(url)); const body = JSON.stringify(options.release ?? release); releaseAuth.inject({ digest: createHash("sha256").update(body).digest("hex") }); return new Response(body); },
    verified: async (pinned, url, check) => {
      verified.push({ release: pinned, url, check });
      return { arrayBuffer: async () => new TextEncoder().encode("{}").buffer };
    },
    makeEngine: (config) => {
      const engine = {
        config, files: {}, runs: [], dead: false, timings: { assetsMs: 1 },
        async init() { await options.init?.(engine); },
        async loadBundleIndex(bytes) { engine.index = bytes; return { result: "ok" }; },
        async flushCache() { engine.files = {}; },
        async mkdir() {},
        async writeFile(path, content) { engine.files[path] = content; },
        setMainFile(path) { engine.main = path; },
        async run(cmd, extra = {}) {
          const files = { ...engine.files };
          engine.runs.push({ cmd, files, extra });
          return options.run ? options.run(engine, files) : { ok: true, html: `<p>${files[engine.main]}</p>`, diagnostics: [], log: "", phaseTimings: { compile: 2 }, bundleStats: { memoHits: 3 } };
        },
        terminate() { engine.dead = true; },
      };
      instances.push(engine);
      return engine;
    },
  });
  return { ...compiler, instances, reads, verified };
}
const tree = (source, assets = {}) => ({ main: "paper/main.tex", texts: { "paper/main.tex": source }, assets });
const base = "https://example.org/latex/";


const warm = harness();
const firstRun = await warm.compile(tree("first", { "fig.png": Uint8Array.of(1) }), { base });
assert.equal(firstRun.html, "<p>first</p>");
assert.deepEqual(firstRun.timings, {
  startup: { latexml: { assetsMs: 1 } },
  passes: [{ kind: "latexml", phaseTimings: { compile: 2 }, bundleStats: { memoHits: 3 } }],
});
const secondRun = await warm.compile(tree("second"), { base });
assert.equal(secondRun.html, "<p>second</p>");
assert.deepEqual(secondRun.timings.startup, {}, "start-up timings are reported on an engine's first run only");
assert.equal(warm.instances.length, 1, "warm edits reuse the engine");
assert.equal(warm.reads.length, 1);
assert.equal(warm.verified.length, 1);
assert.equal(warm.verified[0].check.sha256, "a".repeat(64));
assert.equal(warm.instances[0].config.texliveUrl, "https://example.org/latex/bundles/");
assert.equal(warm.instances[0].runs[1].files["fig.png"], undefined, "deleted files do not leak into a later edit");

// The scheduling duration starts after one-time worker startup, while the
// returned result retains the full wall time for the first compile.
{
  const realNow = Date.now;
  let now = 10_000;
  Date.now = () => now;
  try {
    const timed = harness({
      init: async () => { now += 20_000; },
      run: async () => {
        now += 500;
        return { ok: true, html: "<p>timed</p>", diagnostics: [], log: "" };
      },
    });
    const result = await timed.compile(tree("timed"), { base });
    assert.equal(result.seconds, 20.5, "the result includes worker initialization");
    assert.equal(timed.lastCompileSeconds(), null, "manual compiles do not seed scheduling");
    await timed.compile(tree("timed"), { base, warm: true });
    assert.equal(timed.lastCompileSeconds(), 0.5);
  } finally {
    Date.now = realNow;
  }
}

await warm.compile(tree("new release"), { base, settings: { release: "r2" } });
assert.equal(warm.instances.length, 1, "legacy release settings do not pin HTML previews");
assert.equal(warm.instances[0].dead, false);
warm.cancel({ previewOnly: true, keepWarm: true });

// Aborting the caller must retire an active compile, rather than leaving the
// LaTeXML worker occupied until the long deadline expires.
{
  const controller = new AbortController();
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const active = harness({ run: () => {
    startedResolve();
    return new Promise(() => {});
  } });
  const pending = active.compile(tree("abort me"), { base, signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(active.instances[0].dead, true);
}
warm.cancel({ previewOnly: true, keepWarm: true });
assert.equal(warm.instances[0].dead, false, "switching to PDF and back keeps the idle HTML engine warm");
assert.equal((await warm.compile(tree("after switching"), { base })).html, "<p>after switching</p>");
assert.equal(warm.instances.length, 1, "returning to HTML does not initialize another engine");
assert.equal(warm.verified.length, 1, "returning to HTML does not reload the bundle index");
warm.cancel({ previewOnly: true });
assert.equal(warm.instances[0].dead, true, "normal teardown still releases the warm engine");

const legacyRelease = { format: 2, id: "legacy", engines: { pdftex: {} } };
const legacy = harness();
const pinnedSettings = Object.freeze({ release: "legacy", engine: "pdflatex" });
assert.equal((await legacy.compile(tree("existing document"), { base, settings: pinnedSettings })).ok, true);
assert.equal(legacy.instances[0].config.url, "https://example.org/latex/latexml.worker.js");
assert.equal(pinnedSettings.release, "legacy", "legacy settings remain immutable at the caller");
legacy.cancel();
const unsupported = harness({ release: legacyRelease });
await assert.rejects(unsupported.compile(tree("no renderer"), { base, settings: pinnedSettings }), /does not include the HTML preview renderer/);
assert.equal(unsupported.instances.length, 0);
unsupported.cancel();

const started = deferred(), finish = deferred();
const queue = harness({ run: async (engine, files) => {
  if (engine.runs.length === 1) { started.resolve(); await finish.promise; }
  return { ok: true, html: files[engine.main], diagnostics: [] };
} });
const first = queue.compile(tree("first"), { base });
await started.promise;
const skipped = queue.compile(tree("skipped"), { base });
const skipCheck = assert.rejects(skipped, { name: "Superseded" });
const newestTree = tree("latest", { "fig.png": Uint8Array.of(7, 8) });
const latest = queue.compile(newestTree, { base });
newestTree.texts["paper/main.tex"] = "mutated";
newestTree.assets["fig.png"][0] = 0;
finish.resolve();
await first;
await skipCheck;
assert.equal((await latest).html, "latest");
assert.equal(queue.instances[0].runs.length, 2);
assert.deepEqual(queue.instances[0].runs[1].files["fig.png"], Uint8Array.of(7, 8));
queue.cancel();

const fifoStarted = deferred(), fifoFinish = deferred();
const fifo = harness({ run: async (engine, files) => {
  if (engine.runs.length === 1) { fifoStarted.resolve(); await fifoFinish.promise; }
  return { ok: true, html: files[engine.main] };
} });
const fifoActive = fifo.compile(tree("active"), { base });
await fifoStarted.promise;
const manualFirst = fifo.compile(tree("manual first"), { base, manual: true });
const manualSecond = fifo.compile(tree("manual second"), { base, manual: true });
const fifoPreview = fifo.compile(tree("new preview"), { base });
fifoFinish.resolve();
assert.deepEqual(
  (await Promise.all([fifoActive, manualFirst, manualSecond, fifoPreview])).map((result) => result.html),
  ["active", "manual first", "manual second", "new preview"],
);
assert.deepEqual(fifo.instances[0].runs.map(({ files }) => files["paper/main.tex"]),
  ["active", "manual first", "manual second", "new preview"]);
fifo.cancel();

const protectedStart = deferred(), protectedFinish = deferred();
const protectedQueue = harness({ run: async (engine, files) => {
  if (engine.runs.length === 1) { protectedStart.resolve(); await protectedFinish.promise; }
  return { ok: true, html: files[engine.main], diagnostics: [] };
} });
const protectedFirst = protectedQueue.compile(tree("protected active"), { base, exact: true });
await protectedStart.promise;
const protectedQueued = protectedQueue.compile(tree("protected queued"), { base, exact: true });
const previewQueued = protectedQueue.compile(tree("manual preview"), { base, manual: true });
const previewCheck = assert.rejects(previewQueued, { name: "Superseded" });
protectedQueue.cancel({ previewOnly: true, keepWarm: true });
protectedFinish.resolve();
assert.equal((await protectedFirst).html, "protected active");
assert.equal((await protectedQueued).html, "protected queued", "preview cancellation preserves queued protected work");
await previewCheck;
assert.equal(protectedQueue.instances[0].runs.length, 2);
protectedQueue.cancel();

const initializing = deferred(), initialized = deferred();
let starts = 0;
const cancelled = harness({ init: async () => {
  if (++starts === 1) { initializing.resolve(); await initialized.promise; }
} });
const old = cancelled.compile(tree("old"), { base });
const oldCheck = assert.rejects(old, { name: "Superseded" });
await initializing.promise;
cancelled.cancel({ keepWarm: true });
assert.equal(cancelled.instances[0].dead, true, "switching views still terminates an initializing engine");
assert.equal((await cancelled.compile(tree("new"), { base })).html, "<p>new</p>", "cancelling an initializing worker does not block the next preview");
await oldCheck;
initialized.resolve();
await Promise.resolve();
assert.equal(cancelled.instances[0].runs.length, 0);
cancelled.cancel();

const compiling = deferred();
const active = harness({ run: (engine) => {
  if (engine === active.instances[0]) {
    compiling.resolve();
    return new Promise(() => {});
  }
  return { ok: true, html: "fresh preview" };
} });
const interrupted = active.compile(tree("running"), { base, manual: true });
const interruptedCheck = assert.rejects(interrupted, { name: "Superseded" });
await compiling.promise;
const pending = active.compile(tree("queued"), { base, manual: true });
const pendingCheck = assert.rejects(pending, { name: "Superseded" });
active.cancel({ previewOnly: true, keepWarm: true });
await Promise.all([interruptedCheck, pendingCheck]);
assert.equal(active.instances[0].dead, true, "a view switch terminates an active compile");
assert.equal((await active.compile(tree("returned"), { base })).html, "fresh preview");
active.cancel();

const timed = harness({ run: () => new Promise(() => {}) });
await assert.rejects(timed.compile(tree("loop"), { base }), /timed out/);
assert.equal(timed.instances[0].dead, true);
timed.cancel();

const invalid = harness();
await assert.rejects(invalid.compile({ main: "../escape.tex", texts: { "../escape.tex": "bad" } }, { base }), /Invalid project file path/);
assert.deepEqual(invalid.instances[0].files, {});
assert.equal(invalid.instances[0].dead, true);
invalid.cancel();

const failed = harness({ run: () => ({ ok: false, html: "partial", log: "Undefined macro", diagnostics: [] }) });
const failure = await failed.compile(tree("bad"), { base });
assert.equal(failure.html, null);
assert.equal(failure.diagnostics[0].message, "Undefined macro");
failed.cancel();

const errorLine = "LaTeX Error: Cannot run piped system commands.";
const mismatch = [
  "LaTeX Error: Mismatched LaTeX support files detected.",
  "(LaTeX)        Loading 'expl3.sty' aborted!",
  "(LaTeX)        ",
  "(LaTeX)        The L3 programming layer in the LaTeX format",
  "(LaTeX)        is dated 2024-01-22, but in your TeX tree the files require",
  "(LaTeX)        at least 2026-01-19.",
  "",
  "For immediate help type H <return>: ",
];
const sampleLog = [
  errorLine, "", "For immediate help type H <return>: ", "LaTeX tried to call a system process.",
  ...mismatch, "Library (tcolorbox): 'tcbraster.code.tex' version '6.9.0'",
  errorLine, ...mismatch, "post-processing complete",
].join("\n");
const logged = logDiagnostics(sampleLog, { main: "main.tex", paths: ["main.tex"] });
assert.equal(logged.length, 2);
assert.equal(logged[0].message, errorLine);
assert.ok(logged[1].message.startsWith("LaTeX Error: Mismatched LaTeX support files detected. Loading 'expl3.sty' aborted!"));
assert.ok(logged[1].message.includes("at least 2026-01-19."));
assert.equal(logged[0].hints.length, 1);
assert.equal(logged[1].hints.length, 1);
assert.equal(logged[0].file, "main.tex");
assert.equal(logged[1].file, "main.tex");
assert.deepEqual(logDiagnostics("", { main: "main.tex", paths: ["main.tex"] }), []);

const latexmlError = [
  "\u001b[31mError:undefined:\\sectionhead \u001b[0mThe token T_CS[\\sectionhead] is not defined.",
  "\tat article; line 12 col 3 - line 12 col 14",
  "\tDefining it now as <ltx:ERROR/>",
  "\tIn /latexml-oxide/latexml_core/src/state.rs:1290:7",
].join("\n");
const latexmlLog = [
  "(Loading article_cls.rs... )", latexmlError,
  "Info:xslt:stylesheet Applying XSLT stylesheet: article.xsl",
  "Warning:deprecated:\\oldcmd The command is deprecated.",
  "post-processing complete",
].join("\n");
const latexmlLogged = logDiagnostics(latexmlLog, { main: "main.tex", paths: ["main.tex", "article.tex"] });
assert.equal(latexmlLogged.length, 2);
assert.equal(latexmlLogged[0].severity, "error");
assert.equal(latexmlLogged[0].file, "article.tex");
assert.equal(latexmlLogged[0].line, 12);
assert.equal(latexmlLogged[0].column, 3);
assert.equal(latexmlLogged[0].end_column, 14);
assert.ok(latexmlLogged[0].message.includes("is not defined."));
assert.ok(latexmlLogged[0].message.includes("Defining it now"));
assert.ok(!latexmlLogged[0].message.includes("\u001b"));
assert.ok(!latexmlLogged[0].message.includes("state.rs"));
assert.equal(latexmlLogged[1].severity, "warning");
assert.equal(latexmlLogged[1].file, "main.tex");
assert.equal(latexmlLogged[1].line, 0);

const latexmlPartial = harness({ run: () => ({ ok: true, status: 2, html: "<p>x</p>", log: latexmlError }) });
const partial = await latexmlPartial.compile({
  main: "paper/main.tex", texts: { "paper/main.tex": "x", "paper/article.tex": "y" }, assets: {},
}, { base });
assert.equal(partial.ok, true);
assert.equal(partial.html, "<p>x</p>");
assert.equal(partial.diagnostics.length, 1);
assert.equal(partial.diagnostics[0].severity, "error");
assert.equal(partial.diagnostics[0].file, "paper/article.tex");
assert.equal(partial.diagnostics[0].line, 12);
latexmlPartial.cancel();

let trapRuns = 0;
const trapped = harness({ run: () => ++trapRuns === 1
  ? { ok: false, status: -254, log: "unreachable" }
  : { ok: true, status: 0, html: "recovered" } });
assert.equal((await trapped.compile(tree("trap"), { base })).ok, false);
assert.equal(trapped.instances[0].dead, true, "a runtime trap retires the damaged engine");
assert.equal((await trapped.compile(tree("fixed"), { base })).html, "recovered");
assert.equal(trapped.instances.length, 2);
trapped.cancel();
const footer = '<footer class="ltx_page_footer">\n<div class="ltx_page_logo">Generated  by <a href="http://dlmf.nist.gov/LaTeXML/">LaTeXML <img alt="Mascot Sammy" src="data:image/png;base64,AA=="></a>\n</div></footer>';
const footed = harness({ run: () => ({ ok: true, status: 0, html: `<div class="ltx_page_main"><p>body</p></div>${footer}` }) });
assert.equal((await footed.compile(tree("x"), { base })).html, '<div class="ltx_page_main"><p>body</p></div>', "the LaTeXML page footer is removed from the preview");
footed.cancel();

// `warm` is opt-in: it reaches the compilelatex message only when asked.
const fast = harness();
await fast.compile(tree("fragment one"), { base, warm: true });
await fast.compile(tree("fragment two"), { base });
assert.equal(fast.instances[0].runs[0].cmd, "compilelatex");
assert.deepEqual(fast.instances[0].runs[0].extra, { warm: true }, "warm: true reaches the compilelatex message");
assert.deepEqual(fast.instances[0].runs[1].extra, {}, "the compilelatex message carries no warm field by default");
fast.cancel();

console.log("latex-html: warm resources, snapshots, queued edits, cancellation, deadlines, paths and failures passed");

{
  const { startBuild } = await import("../../src/lib/build-steps.js");
  const stepped = harness({ run: () => ({ ok: true, status: 0, html: "<p>ok</p>", log: "latexml log" }) });
  const build = startBuild("latex-html");
  assert.equal((await stepped.compile(tree("steps"), { base, steps: build })).ok, true);
  const listed = build.list();
  assert.deepEqual(listed.map((step) => step.kind), ["engine", "convert"]);
  assert.ok(listed.every((step) => step.status === "done"));
  assert.equal(listed[1].log, "latexml log");
  build.finish();

  // A deadline ends the running step "timeout".
  const hung = harness({ run: () => new Promise(() => {}) });
  const hungBuild = startBuild("latex-html");
  await assert.rejects(hung.compile(tree("hung"), { base, steps: hungBuild }));
  assert.equal(hungBuild.list().at(-1).kind, "convert");
  assert.equal(hungBuild.list().at(-1).status, "timeout");
  hungBuild.finish();
  stepped.cancel();
}

// Retention writes only changed inputs, deletes removed files, and recovers
// with a complete flush when the controller cannot retain its filesystem.
{
  const { stageEngine } = await import("../../src/lib/latex/staging.js");
  const writes = [];
  let flushes = 0;
  const engine = {
    kind: "latexml", staged: null, files: new Map(), fail: false,
    async mkdir() {},
    async flushCache() { flushes++; this.files.clear(); },
    async writeFile(path, value) { writes.push(path); this.files.set(path, value); },
    async retain(keep) {
      if (this.fail) throw new Error("unsupported");
      for (const path of this.files.keys()) if (!keep.includes(path)) this.files.delete(path);
      return [];
    },
  };
  const asset = Uint8Array.of(1, 2);
  await stageEngine(engine, tree("one", { "fig.png": asset }), { canRetain: true });
  writes.length = 0;
  await stageEngine(engine, tree("two", { "fig.png": asset }), { canRetain: true });
  assert.deepEqual(writes, ["paper/main.tex"]);
  writes.length = 0;
  asset[0] = 9;
  await stageEngine(engine, tree("two", { "fig.png": asset }), { canRetain: true });
  assert.deepEqual(writes, ["fig.png"], "snapshots survive in-place asset mutation");
  writes.length = 0;
  await stageEngine(engine, tree("two"), { canRetain: true });
  assert.equal(engine.files.has("fig.png"), false);
  assert.deepEqual(writes, []);
  assert.equal(flushes, 1);
  engine.fail = true;
  await stageEngine(engine, tree("three"), { canRetain: true });
  assert.equal(flushes, 2);
  assert.deepEqual(writes, ["paper/main.tex"]);
}

// Only successful reused warm conversions contribute to the scheduling EMA.
{
  const realNow = Date.now;
  let now = 0;
  let duration = 1000;
  let ok = true;
  let log = "";
  Date.now = () => now;
  const timedWarm = harness({ run: () => {
    now += duration;
    return { ok, html: ok ? "<p>ok</p>" : null, log };
  } });
  try {
    const options = { base, warm: true };
    await timedWarm.compile(tree("first"), options);
    assert.equal(timedWarm.lastCompileSeconds(), null, "first warm request is startup");
    duration = 2000;
    await timedWarm.compile(tree("second"), options);
    assert.equal(timedWarm.lastCompileSeconds(), 2, "first reused warm request seeds EMA");
    duration = 4000;
    await timedWarm.compile(tree("third"), options);
    assert.equal(timedWarm.lastCompileSeconds(), 2 * 0.7 + 4 * 0.3, "EMA weights the latest sample by 0.3");
    duration = 9000;
    await timedWarm.compile(tree("manual"), { base });
    assert.equal(timedWarm.lastCompileSeconds(), 2 * 0.7 + 4 * 0.3, "manual conversions do not affect EMA");
    ok = false;
    await timedWarm.compile(tree("failure"), options);
    assert.equal(timedWarm.lastCompileSeconds(), 2 * 0.7 + 4 * 0.3, "failed conversions do not affect EMA");
    ok = true;
    log = "warmed preamble in 3.0s";
    await timedWarm.compile(tree("new preamble"), options);
    assert.equal(timedWarm.lastCompileSeconds(), null, "rebuilt preambles reset the estimate");
    log = "";
    duration = 500;
    await timedWarm.compile(tree("reused new preamble"), options);
    assert.equal(timedWarm.lastCompileSeconds(), 0.5);
    const switched = { main: "other.tex", texts: { "other.tex": "other document" }, assets: {} };
    await timedWarm.compile(switched, options);
    assert.equal(timedWarm.lastCompileSeconds(), null, "switching main files resets warm-up");
    await timedWarm.compile(switched, options);
    assert.equal(timedWarm.lastCompileSeconds(), 0.5);
    timedWarm.cancel();
    await timedWarm.compile(switched, options);
    assert.equal(timedWarm.lastCompileSeconds(), null, "a new engine resets warm-up");
  } finally {
    timedWarm.cancel();
    Date.now = realNow;
  }
}
