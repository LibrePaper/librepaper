import { createHash } from "node:crypto";
import { _testing as releaseAuth } from "../../src/lib/latex/release-auth.js";
// Drives the real `latex.js` -- the actual queue, job identity, bibliography
// caching and routing logic -- against a scripted worker and scripted
// local backends, so this check exercises the same code the browser runs
// with none of a browser, a real engine build, a real local app or a real
// fake backends anywhere in reach. `latex.js`'s `_testing.inject` hook is what makes
// that possible; see its doc comment in `src/lib/latex.js`.
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

const enc = new TextEncoder();
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF"

// --- A scripted worker, speaking the section 2.4 protocol ------------------
//
// Every scenario below sets `worker().texReplies`/`.bibtexReplies` to an
// explicit, ordered script of what the next `tex`/`bibtex` command should
// answer (the last entry repeats once the script is exhausted, which is
// convenient for "keep succeeding cleanly" tails). This is deliberately not
// a simulation of a real TeX engine's aux/bcf bookkeeping -- `bibliography.js`
// already has its own fixture-based check for that -- it is just enough of
// the protocol for `latex.js`'s own orchestration to be exercised honestly.
class FakeWorker {
  constructor() {
    this.messages = [];
    this.onmessage = null;
    this.onerror = null;
    this.dead = false;
    this.staged = [];
    // A scenario that needs its script in place before the worker's first
    // message (the queue-semantics gate, below) sets `FakeWorker.nextTex...`
    // ahead of calling `compile()`; everyone else just mutates `worker()
    // .texReplies` once the (already-created, reused) worker is in hand.
    this.texReplies = FakeWorker.nextTexReplies || [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
    this.bibtexReplies = FakeWorker.nextBibtexReplies || [{ status: 0, bbl: enc.encode("BBL"), blg: "" }];
    FakeWorker.nextTexReplies = null;
    FakeWorker.nextBibtexReplies = null;
    this.bibtexCalls = [];
    if (FakeWorker.onCreate) FakeWorker.onCreate(this);
  }
  postMessage(message) {
    if (this.dead) throw new Error("posted to a terminated worker");
    this.messages.push(message);
    if (FakeWorker.dropNextCommand === message.cmd) {
      FakeWorker.dropNextCommand = null;
      return; // emulate a worker that accepts an RPC but never answers it
    }
    Promise.resolve().then(async () => {
      if (this.dead) return;
      try {
        if (message.cmd === "configure") return this.reply(message.id, { engines: [] });
        if (message.cmd === "stage") {
          this.staged.push(message);
          return this.reply(message.id, {});
        }
        if (message.cmd === "write") return this.reply(message.id, {});
        if (message.cmd === "read") return this.reply(message.id, { bytes: null });
        if (message.cmd === "makeindex") return this.reply(message.id, { ind: null, ilg: "" });
        if (message.cmd === "tex") {
          const script = this.texReplies;
          const next = script.length > 1 ? script.shift() : script[0];
          const built = typeof next === "function" ? await next(message) : next;
          return this.reply(message.id, built);
        }
        if (message.cmd === "bibtex") {
          this.bibtexCalls.push(message);
          FakeWorker.totalBibtexCalls += 1; // survives a settings change recreating the worker instance
          const script = this.bibtexReplies;
          const next = script.length > 1 ? script.shift() : script[0];
          const built = typeof next === "function" ? await next(message) : next;
          return this.reply(message.id, built);
        }
        return this.reply(message.id, {});
      } catch (error) {
        this.onmessage?.({ data: { id: message.id, failed: String(error?.message || error) } });
      }
    });
  }
  reply(id, extra) {
    this.onmessage?.({ data: { id, ok: true, ...extra } });
  }
  terminate() {
    this.dead = true;
  }
  crash(message) {
    this.onerror?.({ message });
  }
}

FakeWorker.totalBibtexCalls = 0;
FakeWorker.dropNextCommand = null;

let liveWorker = null;
FakeWorker.onCreate = (instance) => {
  liveWorker = instance;
};
const worker = () => liveWorker;

// Format 2: `release.json` carries `engines`/`files`/`bundles`/
// `bibliography`/`source`, every path relative to the release directory, and
// resolves package files through its bundles index. `FakeWorker` above answers
// `configure` unconditionally, so these fields are for realism against
// `latex.js`'s own reads of the release rather than exercised by `worker.js`
// itself here; section 15 below drives the real `worker.js` and its
// `format`/`bundles` checks directly.
const RELEASE = {
  format: 2,
  id: "r1",
  engines: {},
  files: {},
  bundles: { index: "bundles/bundles.json" },
};
function jsonResponse(body) {
  releaseAuth.inject({ digest: createHash("sha256").update(JSON.stringify(body)).digest("hex") });
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

const fakeFetch = async (url) => {
  const key = typeof url === "string" ? url : url.toString();
  return jsonResponse(RELEASE);
};

const latex = await import("../../src/lib/latex.js");
// Live helper identities ignore prose edits but track citations and databases.
{
  const tree = { main: "paper.tex", texts: { "paper.tex": "\\bibliography{refs}\n\\cite{one} prose", "refs.bib": "entry" } };
  const first = latex.texyonHelperInputs(tree);
  assert.equal(first.bibliography, true);
  assert.equal(first.index, false);
  assert.equal(latex.texyonHelperInputs({ ...tree, texts: { ...tree.texts, "paper.tex": tree.texts["paper.tex"] + " more prose" } }).identity, first.identity);
  assert.notEqual(latex.texyonHelperInputs({ ...tree, texts: { ...tree.texts, "refs.bib": "changed" } }).identity, first.identity);
  assert.notEqual(latex.texyonHelperInputs({ ...tree, texts: { ...tree.texts, "paper.tex": "\\bibliography{refs}\n\\cite{two}" } }).identity, first.identity);
  assert.equal(latex.texyonHelperInputs({ main: "main.tex", texts: { "main.tex": "% \\makeindex\nplain" } }).index, false);
  assert.equal(latex.texyonHelperInputs({ main: "main.tex", texts: { "main.tex": "\\makeindex\n\\index{entry}" } }).index, true);
}
const bibliography = await import("../../src/lib/latex/bibliography.js");
const projectionDigest = await import("../../src/lib/projection-digest.js");
const { exportFile } = await import("../../src/lib/reader/exports.js");
const { render } = await import("../../src/lib/renderers.js");

function tick(times = 1) {
  let p = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise((resolve) => setImmediate(resolve)));
  return p;
}

/// Polls `done` once per turn of the event loop until it holds or `ms` have
/// passed. A turn is microseconds, so a budget counted in turns is a budget
/// of a few milliseconds: enough on a warm laptop, not on a two-core runner
/// where `crypto.subtle.digest` waits its turn on the threadpool. Time is
/// the bound, and the loop keeps spinning so I/O completions are seen.
async function until(done, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await tick();
  return done();
}

/// Waits until the worker created for the current compile actually exists.
/// The path from `compile()` to the first `new Worker(...)` crosses several
/// real awaits (the release fetch, `crypto.subtle.digest` for the job
/// identity), so a fixed tick count is a race; polling is not.
async function untilWorker(previous) {
  await until(() => worker() !== previous);
  assert.notEqual(worker(), previous, "a worker was created");
  return worker();
}

async function untilMessage(target, pred) {
  if (await until(() => target.messages.some(pred))) return;
  throw new Error("expected message was not observed in time");
}

function tree(main, text, assets = {}) {
  return { main, texts: { [main]: text }, assets };
}

// Explicit "checked and unavailable" overrides -- see `_testing.inject`'s
// doc comment in `src/lib/latex.js` for why `null` here differs from leaving
// the field out.

let projectCounter = 0;
function nextProject() {
  projectCounter += 1;
  return `project-${projectCounter}`;
}

// ============================================================================
// 1 & 2. Queue semantics and job identity.
// ============================================================================
{
  const project = nextProject();
  let gateResolve;
  const gate = new Promise((resolve) => {
    gateResolve = resolve;
  });
  let pass = 0;

  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  const treeA = tree("main.tex", "A");
  const treeB = tree("main.tex", "B");
  const treeC = tree("main.tex", "C");

  FakeWorker.nextTexReplies = [
    async (message) => {
      pass += 1;
      const staged = worker().staged.at(-1).tree.texts[message.main];
      if (pass === 1) await gate;
      return { status: 0, pdf: PDF, synctex: null, log: `ok:${staged}`, outputs: {} };
    },
  ];

  const first = latex.compile(treeA);
  const w = await untilWorker(null);
  await untilMessage(w, (m) => m.cmd === "tex");

  const second = latex.compile(treeB);
  const third = latex.compile(treeC); // replaces `second` in the queue before it ever runs

  const stagesBeforeRelease = worker().staged.length;
  gateResolve();
  const [resultFirst, resultSecond, resultThird] = await Promise.all([first, second, third]);

  assert.equal(stagesBeforeRelease, 1, "the queued job did not stage until the running one finished");
  assert.equal(resultSecond, resultThird, "a replaced request receives the replacing result");
  assert.match(resultThird.log, /ok:C$/, "the queue always ran the newest tree, not the replaced one");
  assert.equal(worker().staged.length, 2, "exactly two jobs ran: A, then the winner of the queue (C)");
  assert.ok(!worker().staged.some((m) => m.tree.texts["main.tex"] === "B"), "B was discarded, never staged");

  // Job identity: id, snapshot and every echoed field.
  assert.equal(resultFirst.job.id, `${project}:${resultFirst.job.generation}`);
  assert.equal(resultFirst.job.project, project);
  assert.equal(resultFirst.job.engine, "pdflatex");
  assert.equal(resultFirst.job.release, "r1");
  assert.equal(resultFirst.job.main, "main.tex");
  assert.match(resultFirst.job.snapshot, /^[0-9a-f]{64}$/, "snapshot is a sha256 hex digest");
  assert.ok(resultThird.job.generation > resultFirst.job.generation, "generation increases per job that actually runs");
}

// Preview cancellation and caller abort leave protected LaTeX builds intact.
{
  const project = nextProject();
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  let passes = 0;
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });
  latex._testing.retireWorker();
  FakeWorker.nextTexReplies = [async () => {
    if (++passes === 1) await gate;
    return { status: 0, pdf: PDF, synctex: null, log: `pass:${passes}`, outputs: {} };
  }];
  const previous = worker();
  const first = latex.compile(tree("main.tex", "protected active"), { exact: true });
  const w = await untilWorker(previous);
  await untilMessage(w, (m) => m.cmd === "tex");
  const controller = new AbortController();
  const aborted = latex.compile(tree("main.tex", "aborted preview"), { signal: controller.signal });
  const protectedQueued = latex.compile(tree("main.tex", "protected queued"), { exact: true });
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  latex.setPreviewOutput("pdf");
  latex.cancelPreview();
  assert.equal(latex.settings().output, "pdf");
  releaseFirst();
  await first;
  const protectedResult = await protectedQueued;
  assert.equal(protectedResult.compiledTree.texts["main.tex"], "protected queued");
  assert.deepEqual(worker().staged.map((message) => message.tree.texts["main.tex"]), ["protected active", "protected queued"], "aborted preview work is never staged and preview cancellation preserves protected work");
}

// Manual previews run in FIFO order and can still be canceled with other previews.
{
  const project = nextProject();
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const reply = { status: 0, pdf: PDF, log: "", outputs: {} };
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex" } });
  latex._testing.retireWorker();
  FakeWorker.nextTexReplies = [async () => { await gate; return reply; }];
  const previous = worker();
  const first = latex.compile(tree("main.tex", "first preview"));
  const w = await untilWorker(previous);
  await untilMessage(w, (message) => message.cmd === "tex");
  const a = latex.compile(tree("main.tex", "first manual preview"), { manual: true });
  const b = latex.compile(tree("main.tex", "second manual preview"), { manual: true });
  const last = latex.compile(tree("main.tex", "last preview"));
  const ordered = Promise.all([first, a, b, last]);
  latex.configure({ project, settings: { engine: "pdflatex" } });
  releaseFirst();
  await ordered;
  await tick();
  const staged = () => w.staged.map((message) => message.tree.texts["main.tex"]);
  assert.deepEqual(staged(), ["first preview", "first manual preview", "second manual preview", "last preview"]);

  let releaseManual;
  w.texReplies = [async () => new Promise((resolve) => { releaseManual = () => resolve(reply); })];
  const active = latex.compile(tree("main.tex", "canceled active manual"), { manual: true });
  assert.ok(await until(() => releaseManual));
  w.texReplies = [reply];
  const queued = latex.compile(tree("main.tex", "canceled queued manual"), { manual: true });
  const exact = latex.compile(tree("main.tex", "retained exact"), { manual: true, exact: true });
  const canceled = Promise.all([assert.rejects(active, { name: "Superseded" }), assert.rejects(queued, { name: "Superseded" })]);
  latex.cancelPreview();
  releaseManual();
  await canceled;
  assert.equal((await exact).ok, true);
  assert.deepEqual(staged().slice(-2), ["canceled active manual", "retained exact"]);
}

// Same-project preferences preserve exact jobs' engines, including jobs that
// are still queued when the preview switches to TeXyoN.
{
  const project = nextProject();
  const received = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async (input) => { received.push(input); return { ok: true, pdf: PDF }; }, cancel() {},
  } });
  latex.configure({ project, settings: { engine: "pdflatex" } });
  latex._testing.retireWorker();
  FakeWorker.nextTexReplies = [async () => { await gate; return { status: 0, pdf: PDF, log: "", outputs: {} }; }];
  const previous = worker();
  const active = latex.compile(tree("main.tex", "active export"), { exact: true });
  const w = await untilWorker(previous);
  await untilMessage(w, (message) => message.cmd === "tex");
  const queued = latex.compile(tree("main.tex", "queued export"), { exact: true });
  const stale = latex.compile(tree("main.tex", "stale preview"));
  const superseded = assert.rejects(stale, { name: "Superseded" });
  latex.configure({ project, settings: { engine: "texyon" } });
  const preview = tree("main.tex", "new preview");
  const rendered = latex.compile(preview);
  releaseFirst();
  await superseded;
  const [first, second, current] = await Promise.all([active, queued, rendered]);
  assert.equal(w.dead, false);
  assert.equal(first.job.engine, "pdflatex");
  assert.equal(second.job.engine, "pdflatex");
  assert.equal(first.ok && second.ok && current.ok, true);
  assert.deepEqual(w.staged.map((message) => message.tree.texts["main.tex"]), ["active export", "queued export"]);
  assert.deepEqual(received, [preview]);
}

// ============================================================================
// 3, 4, 5. BibTeX: first run + reruns until settled; prose reuse; citation
// invalidation -- all within one project, so the bibliography cache and the
// staged-generated-state reuse actually apply across compiles.
// ============================================================================
{
  const project = nextProject();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  const auxWithA = () => enc.encode("\\bibdata{refs}\n\\citation{a}\n");
  const auxWithAB = () => enc.encode("\\bibdata{refs}\n\\citation{a}\n\\citation{b}\n");

  // --- 3. First BibTeX run, then two reruns until `rerun()` is false.
  worker().texReplies = [
    { status: 0, pdf: PDF, synctex: null, log: "LaTeX Warning: Citation `a' on page 1 undefined on input line 1.", outputs: { "main.aux": auxWithA() } },
    { status: 0, pdf: PDF, synctex: null, log: "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.", outputs: { "main.aux": auxWithA() } },
    { status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.aux": auxWithA() } },
  ];
  worker().bibtexReplies = [{ status: 0, bbl: enc.encode("BBL-a"), blg: "" }];

  const bibtexBefore0 = worker().bibtexCalls.length;
  const texBefore0 = worker().messages.filter((m) => m.cmd === "tex").length;
  const t1 = tree("main.tex", "citing a", { "refs.bib": enc.encode("@book{a,}") });
  const r1 = await latex.compile(t1);
  assert.equal(r1.ok, true);
  assert.equal(worker().bibtexCalls.length - bibtexBefore0, 1, "exactly one BibTeX run");
  assert.equal(worker().messages.filter((m) => m.cmd === "tex").length - texBefore0, 3, "the first pass plus two reruns");
  assert.equal(r1.provenance.bibliography, "bibtex");

  // --- 4. A prose-only edit: same citations, so the aux content -- and
  // therefore the bibliography identity -- is unchanged. The worker reports
  // the bbl it already has (staged from the previous job) and no undefined
  // citation, so no BibTeX command is sent at all.
  const bibtexBefore = worker().bibtexCalls.length;
  worker().texReplies = [
    { status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.aux": auxWithA(), "main.bbl": enc.encode("BBL-a") } },
  ];
  const t2 = tree("main.tex", "citing a, now with a longer sentence around it", { "refs.bib": enc.encode("@book{a,}") });
  const r2 = await latex.compile(t2);
  assert.equal(r2.ok, true);
  assert.equal(worker().bibtexCalls.length, bibtexBefore, "a prose edit reused the cached bibliography; no BibTeX run");

  // --- 5. A citation edit: the aux gains `\citation{b}`, which changes the
  // bibliography identity and must trigger a fresh BibTeX run.
  worker().texReplies = [
    { status: 0, pdf: PDF, synctex: null, log: "LaTeX Warning: Citation `b' on page 1 undefined on input line 1.", outputs: { "main.aux": auxWithAB() } },
    { status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.aux": auxWithAB() } },
  ];
  worker().bibtexReplies = [{ status: 0, bbl: enc.encode("BBL-ab"), blg: "" }];
  const t3 = tree("main.tex", "citing a and b", { "refs.bib": enc.encode("@book{a,}@book{b,}") });
  const r3 = await latex.compile(t3);
  assert.equal(r3.ok, true);
  assert.equal(worker().bibtexCalls.length, bibtexBefore + 1, "a citation edit reran BibTeX");
}

// ============================================================================
// 10. Cancel/supersede.
// ============================================================================
{
  const project = nextProject();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const activeWorker = worker();
  const messagesBefore = activeWorker.messages.length;
  activeWorker.texReplies = [
    async () => {
      await gate;
      return { status: 0, pdf: PDF, synctex: null, log: "", outputs: {} };
    },
  ];

  const running = latex.compile(tree("main.tex", "running"));
  await until(() => activeWorker.messages.slice(messagesBefore).some((message) => message.cmd === "tex"));
  const queued = latex.compile(tree("main.tex", "queued"));

  latex.cancel();
  await assert.rejects(running, (error) => error.name === "Superseded");
  await assert.rejects(queued, (error) => error.name === "Superseded");

  release(); // let the abandoned background run settle; nothing should observe it
  await tick(3);
}

// ============================================================================
// 11. Deadline.
// ============================================================================
{
  const project = nextProject();
  // Advance the fake clock when the first pass resolves, independently of how
  // many setup operations run before that RPC.
  let clock = 0;
  const fakeNow = () => clock;
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, now: fakeNow, deadlineMs: 1000 });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  // Always asks for a rerun, so the loop's next-iteration deadline check --
  // not `MAX_PASSES` -- is what has to stop it.
  latex._testing.retireWorker();
  const previousWorker = worker();
  FakeWorker.nextTexReplies = [async () => {
    clock = 1001;
    return { status: 0, pdf: PDF, synctex: null, log: "Rerun to get cross-references right.", outputs: {} };
  }];
  const compiling = latex.compile(tree("main.tex", "never converges"));
  const deadlineWorker = await untilWorker(previousWorker);
  await untilMessage(deadlineWorker, (message) => message.cmd === "tex");
  const result = await compiling;
  // Pass 1 produced a PDF, so the ceiling hands it back with a warning.
  assert.equal(result.ok, true);
  assert.equal(result.failure, null);
  assert.equal(
    deadlineWorker.messages.filter((m) => m.cmd === "tex").length,
    1,
    "stopped after the deadline, not after 8 passes",
  );

  latex._testing.inject({ now: () => Date.now(), deadlineMs: latex.DEADLINE_MS });
}

// The step limit bounds one worker call; the deadline bounds the whole job.
// These use real timers and the real clock with small limits.
{
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const STEP = 300;
  const rerun = { status: 0, pdf: PDF, synctex: null, log: "Rerun to get cross-references right.", outputs: {} };
  const clean = { status: 0, pdf: PDF, synctex: null, log: "", outputs: {} };
  const slow = (ms, reply, during) => async () => {
    if (during) { await sleep(ms / 2); during(); await sleep(ms / 2); } else await sleep(ms);
    return reply;
  };
  const run = async (name, limits, script) => {
    latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, ...limits });
    latex.configure({ project: nextProject(), settings: { engine: "pdflatex", release: "r1" } });
    latex._testing.retireWorker();
    FakeWorker.nextTexReplies = script;
    const result = await latex.compile(tree("main.tex", name));
    latex._testing.retireWorker();
    return result;
  };

  // (a) Three healthy passes together exceed the step limit but not the ceiling.
  const a = await run("steps add up", { stepMs: STEP, deadlineMs: 10_000 }, [
    slow(STEP * 0.6, rerun), slow(STEP * 0.6, rerun), slow(STEP * 0.6, clean),
  ]);
  assert.equal(a.ok, true, "passes that each fit in a step complete although their total exceeds it");

  // (b) One pass longer than the step limit times out.
  const b = await run("one slow step", { stepMs: STEP, deadlineMs: 10_000 }, [slow(STEP * 2, clean)]);
  assert.equal(b.ok, false);
  assert.equal(b.failure.kind, "timeout");

  // (c) Progress from the worker extends the step.
  const c = await run("progress extends", { stepMs: STEP, deadlineMs: 10_000 }, [
    slow(STEP * 1.5, clean, () => worker().onmessage({ data: { cmd: "progress", done: 1, total: 2, scope: "tex" } })),
  ]);
  assert.equal(c.ok, true, "a progress message re-arms the step timer");

  // (d) The job ceiling still applies when every step fits.
  const d = await run("ceiling", { stepMs: 400, deadlineMs: 500 }, [
    slow(300, rerun), slow(300, rerun), slow(300, clean),
  ]);
  assert.equal(d.ok, true, "pass 1 produced a PDF, so the ceiling keeps it");
  assert.equal(d.failure, null);

  // (e) Pass 1 yields a PDF and asks for a rerun; pass 2 exceeds the step
  // limit. The earlier PDF comes back as a usable result with a warning.
  const early = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x31]);
  const e = await run("partial after timeout", { stepMs: STEP, deadlineMs: 10_000 }, [
    async () => ({ status: 0, pdf: early, synctex: null, log: "Rerun to get cross-references right.", outputs: {} }),
    slow(STEP * 2, clean),
  ]);
  assert.equal(e.ok, true);
  assert.deepEqual(Array.from(e.pdf), Array.from(early), "the PDF is pass 1's");
  assert.equal(e.failure, null);
  assert.ok(e.diagnostics.some((one) => one.severity === "warning" && /ran out of time/.test(one.message)));
  assert.ok(e.attempts.some((one) => one.reason === "timeout"), "the timeout stays in attempts");

  // (f) A timeout during pass 1 has no PDF to keep and still fails.
  const f = await run("timeout in pass one", { stepMs: STEP, deadlineMs: 10_000 }, [slow(STEP * 2, clean)]);
  assert.equal(f.ok, false);
  assert.equal(f.failure.kind, "timeout");

  latex._testing.inject({ stepMs: latex.STEP_MS, deadlineMs: latex.DEADLINE_MS });
}

// A hung release fetch cannot hold the queued job behind the same pending
// cache promise after its deadline; each caller still gets an ordinary result.
{
  latex.at("/deadline-resource/");
  let fetches = 0;
  latex._testing.inject({
    worker: FakeWorker,
    deadlineMs: 200,
    fetch: async () => {
      fetches++;
      if (fetches === 1) return new Promise(() => {});
      return jsonResponse(RELEASE);
    },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  const blocked = latex.compile(tree("main.tex", "resource timeout"));
  const queued = latex.compile(tree("main.tex", "resource retry"));
  const expired = await blocked;
  assert.equal(expired.failure.kind, "timeout");
  assert.equal((await queued).ok, true, "the next release fetch and worker job make progress");
  assert.equal(fetches, 2, "a timed-out pending release promise was evicted");
}

// A worker RPC timeout retires the non-responsive worker and rejects its
// pending call; a queued compile then configures a fresh worker and completes.
{
  latex.at("/deadline-config/");
  const previousWorker = worker();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, deadlineMs: 200 });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.dropNextCommand = "configure";
  const blocked = latex.compile(tree("main.tex", "configure timeout"));
  const firstWorker = await untilWorker(previousWorker);
  await untilMessage(firstWorker, (message) => message.cmd === "configure");
  const queued = latex.compile(tree("main.tex", "configure retry"));
  assert.equal((await blocked).failure.kind, "timeout");
  assert.equal(firstWorker.dead, true, "a timed-out setup worker is retired");
  assert.equal((await queued).ok, true, "a queued compile configures a fresh worker");
}

// A Biber callback may report progress after its per-job wait has timed out.
// That late callback belongs to the expired job and must not replace the
// status of the queued compile.
{
  latex.at("/deadline-biber-progress/");
  const previousWorker = worker();
  let reportLateProgress;
  latex._testing.inject({
    worker: FakeWorker,
    fetch: fakeFetch,
    deadlineMs: 200,
    biber: { runBiber: (_request, { onProgress }) => {
      reportLateProgress = onProgress;
      return new Promise(() => {});
    } },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.nextTexReplies = [{
    status: 0, pdf: PDF, synctex: null,
    log: "Please (re)run Biber on the file: main\n",
    outputs: { "main.bcf": enc.encode('<bcf:controlfile><bcf:datasource type="file">refs.bib</bcf:datasource></bcf:controlfile>') },
  }];
  const expired = latex.compile(tree("main.tex", "biber timeout", { "refs.bib": enc.encode("@book{x,}") }));
  const firstWorker = await untilWorker(previousWorker);
  await until(() => reportLateProgress !== undefined);
  firstWorker.texReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
  const queued = latex.compile(tree("main.tex", "after biber timeout"));
  // Pass 1 had already produced a PDF, so the Biber timeout keeps it (#136).
  const expiredResult = await expired;
  assert.equal(expiredResult.ok, true, "a Biber timeout after a PDF keeps that PDF");
  assert.equal(expiredResult.failure, null);
  assert.ok(expiredResult.attempts.some((attempt) => attempt.stage === "browser-biber" && attempt.reason === "timeout"));
  assert.equal(firstWorker.dead, false, "the reusable TeX worker is not retired for a Biber timeout");
  assert.equal((await queued).ok, true, "the queued compile finishes after Biber times out");
  assert.equal(latex.status().progress, null, "the completed queued job has no stale progress");
  reportLateProgress({ done: 9, total: 10, scope: "expired Biber" });
  assert.equal(latex.status().progress, null, "late Biber progress cannot overwrite the newer job status");
}

// The Biber asset waiter is scoped to its compile: canceling while it is
// waiting aborts that waiter and never starts a Biber worker later.
{
  latex.at("/deadline-biber-cancel/");
  const previousWorker = worker();
  let biberSignal = null;
  latex._testing.inject({
    worker: FakeWorker,
    fetch: fakeFetch,
    deadlineMs: 500,
    biber: { runBiber: (_request, { signal }) => {
      biberSignal = signal;
      return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }));
    } },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.nextTexReplies = [{
    status: 0, pdf: PDF, synctex: null,
    log: "Please (re)run Biber on the file: main\n",
    outputs: { "main.bcf": enc.encode('<bcf:controlfile><bcf:datasource type="file">refs.bib</bcf:datasource></bcf:controlfile>') },
  }];
  const waiting = latex.compile(tree("main.tex", "biber wait", { "refs.bib": enc.encode("@book{x,}") }));
  const compilingWorker = await untilWorker(previousWorker);
  await until(() => biberSignal !== null);
  latex.cancel();
  await assert.rejects(waiting, (error) => error.name === "Superseded");
  assert.equal(biberSignal.aborted, true, "cancel aborts the per-job Biber load/run signal");
  assert.ok(compilingWorker.dead === false, "canceling a Biber waiter leaves the reusable TeX worker intact");
}

// A helper RPC timeout retires its non-responsive worker and the queued job
// advances on a fresh instance.
{
  latex.at("/deadline-helper/");
  const previousWorker = worker();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, deadlineMs: 200 });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.dropNextCommand = "makeindex";
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.idx": enc.encode("\\indexentry{alpha}{1}\n") } }];
  const blocked = latex.compile(tree("main.tex", "helper timeout"));
  const firstWorker = await untilWorker(previousWorker);
  await untilMessage(firstWorker, (message) => message.cmd === "makeindex");
  const queued = latex.compile(tree("main.tex", "helper retry"));
  const expired = await blocked;
  // The pass before makeindex produced a PDF, so the timeout keeps it (#136).
  assert.equal(expired.ok, true, "a makeindex timeout after a PDF keeps that PDF");
  assert.ok(expired.attempts.some((attempt) => attempt.stage === "makeindex" && attempt.reason === "timeout"));
  assert.equal(firstWorker.dead, true, "the timed-out helper worker was retired");
  assert.equal((await queued).ok, true, "the queued compile progresses on a fresh worker");
}

// The whole-job deadline bounds source hashing before a worker exists. A
// held digest must settle as a timeout and release the queue.
{
  latex.at("/deadline-source-digest/");
  let digestStarted = false;
  let releaseDigest;
  const heldDigest = new Promise((resolve) => { releaseDigest = resolve; });
  let digestFinished;
  const finished = new Promise((resolve) => { digestFinished = resolve; });
  let holdFirstDigest = true;
  latex._testing.inject({
    worker: FakeWorker,
    fetch: fakeFetch,
    deadlineMs: 2000,
    snapshotDigest: async (input) => {
      if (holdFirstDigest) {
        holdFirstDigest = false;
        digestStarted = true;
        await heldDigest;
        digestFinished();
        return "f".repeat(64);
      }
      return projectionDigest.snapshotDigest(input);
    },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  const expiringDigest = latex.compile(tree("main.tex", "source digest timeout"));
  try {
    assert.equal(await until(() => digestStarted), true, "the job reaches source hashing before the deadline");
    FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
    const queuedAfterDigest = latex.compile(tree("main.tex", "queued after source digest timeout"));
    let queuedDigestSettled = false;
    let queuedDigestResult;
    let queuedDigestError;
    queuedAfterDigest.then((result) => {
      queuedDigestResult = result;
      queuedDigestSettled = true;
    }, (error) => {
      queuedDigestError = error;
      queuedDigestSettled = true;
    });
    const digestTimeout = await expiringDigest;
    assert.equal(digestTimeout.failure.kind, "timeout", "source hashing is covered by the whole-job deadline");
    assert.equal(digestTimeout.job.snapshot, "", "the failed pre-job digest is not reported as a completed snapshot");
    assert.equal(await until(() => queuedDigestSettled, 10_000), true, "the queue settles while the expired digest remains held");
    assert.equal(queuedDigestError, undefined, "the queued compile does not reject");
    assert.equal(queuedDigestResult.ok, true, "the queued compile succeeds before the old digest is released");
  } finally {
    releaseDigest();
    if (digestStarted) await finished;
    latex._testing.inject({ snapshotDigest: projectionDigest.snapshotDigest, deadlineMs: latex.DEADLINE_MS });
  }
}

// The same deadline bounds bibliography identity work after TeX: a stalled
// hash releases the queue without retiring an otherwise responsive worker.
{
  latex.at("/deadline-bibliography-identity/");
  const previousWorker = worker();
  let releaseIdentity;
  const heldIdentity = new Promise((resolve) => { releaseIdentity = resolve; });
  let holdFirstIdentity = true;
  let identityStarted = false;
  let identityFinished;
  const finished = new Promise((resolve) => { identityFinished = resolve; });
  latex._testing.inject({
    worker: FakeWorker,
    fetch: fakeFetch,
    deadlineMs: 3000,
    bibliographyIdentity: async (input) => {
      if (holdFirstIdentity) {
        holdFirstIdentity = false;
        identityStarted = true;
        await heldIdentity;
      }
      try {
        return await bibliography.identity(input);
      } finally {
        identityFinished();
      }
    },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.nextTexReplies = [{
    status: 0, pdf: PDF, synctex: null, log: "",
    outputs: { "main.aux": enc.encode("\\bibdata{refs}\n\\citation{a}\n") },
  }];
  const expiring = latex.compile(tree("main.tex", "identity timeout", { "refs.bib": enc.encode("@book{x,}") }));
  let compilingWorker;
  try {
    compilingWorker = await untilWorker(previousWorker);
    assert.equal(await until(() => identityStarted), true, "the source snapshot reaches bibliography identity before timeout");
    compilingWorker.texReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
    const queued = latex.compile(tree("main.tex", "queued after identity timeout"));
    let queuedIdentitySettled = false;
    let queuedIdentityResult;
    let queuedIdentityError;
    queued.then((result) => {
      queuedIdentityResult = result;
      queuedIdentitySettled = true;
    }, (error) => {
      queuedIdentityError = error;
      queuedIdentitySettled = true;
    });

    const timedOut = await expiring;
    // The pass before the bibliography produced a PDF, so the timeout keeps it (#136).
    assert.equal(timedOut.ok, true, "a bibliography timeout after a PDF keeps that PDF");
    assert.ok(timedOut.attempts.some((attempt) => attempt.reason === "timeout"), "stalled identity hashing consumes the compile deadline");
    assert.match(timedOut.job.snapshot, /^[0-9a-f]{64}$/, "the completed source snapshot remains attached to the timeout result");
    assert.equal(await until(() => queuedIdentitySettled, 10_000), true, "the queue settles while the old identity remains held");
    assert.equal(queuedIdentityError, undefined, "the queued compile does not reject");
    assert.equal(queuedIdentityResult.ok, true, "the queued compile succeeds before the old identity is released");
    assert.equal(compilingWorker.dead, false, "a hashing timeout does not retire the responsive worker");
  } finally {
    releaseIdentity();
    if (identityStarted) await finished;
    latex._testing.inject({ bibliographyIdentity: bibliography.identity, deadlineMs: latex.DEADLINE_MS });
  }
  await tick(1);
  assert.equal(compilingWorker.bibtexCalls.length, 0, "a late identity does not dispatch BibTeX after timeout");
}

// Cancellation while bibliography hashing is in flight must stop the stale
// run before it dispatches BibTeX on a worker reused by a replacement job.
{
  latex.at("/cancel-bibliography-identity/");
  const previousWorker = worker();
  let identityStarted;
  const started = new Promise((resolve) => { identityStarted = resolve; });
  let identityFinished;
  const finished = new Promise((resolve) => { identityFinished = resolve; });
  let releaseIdentity;
  const heldIdentity = new Promise((resolve) => { releaseIdentity = resolve; });
  let holdFirstIdentity = true;
  latex._testing.inject({
    worker: FakeWorker,
    fetch: fakeFetch,
    bibliographyIdentity: async (input) => {
      if (holdFirstIdentity) {
        holdFirstIdentity = false;
        identityStarted();
        await heldIdentity;
      }
      const identity = await bibliography.identity(input);
      if (!holdFirstIdentity) identityFinished();
      return identity;
    },
  });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.nextTexReplies = [{
    status: 0, pdf: PDF, synctex: null, log: "",
    outputs: { "main.aux": enc.encode("\\bibdata{refs}\n\\citation{a}\n") },
  }];
  const canceled = latex.compile(tree("main.tex", "identity wait", { "refs.bib": enc.encode("@book{x,}") }));
  const compilingWorker = await untilWorker(previousWorker);
  await started;
  latex.cancel();
  await assert.rejects(canceled, (error) => error.name === "Superseded");

  compilingWorker.texReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
  const replacement = latex.compile(tree("main.tex", "replacement after identity cancel"));
  assert.equal((await replacement).ok, true, "a replacement compile can reuse the worker while old hashing is held");
  assert.equal(compilingWorker.dead, false, "identity cancellation does not retire a worker with no pending RPC");
  const bibtexBeforeRelease = FakeWorker.totalBibtexCalls;

  releaseIdentity();
  await finished;
  await tick(1);
  assert.equal(FakeWorker.totalBibtexCalls, bibtexBeforeRelease, "the stale identity continuation does not dispatch BibTeX");
  assert.equal(compilingWorker.dead, false, "the stale job does not affect the replacement worker");
}

// A canceled hung helper is an orphan: the worker stays until the helper's
// own deadline fires and retires it. The replacement waits for that, so the
// old deadline can never retire the replacement's in-flight RPC.
{
  latex.at("/deadline-helper-cancel/");
  const previousWorker = worker();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, deadlineMs: 1500 });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });
  FakeWorker.dropNextCommand = "makeindex";
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.idx": enc.encode("\\indexentry{alpha}{1}\n") } }];
  const canceled = latex.compile(tree("main.tex", "cancel hung helper"));
  const firstWorker = await untilWorker(previousWorker);
  await untilMessage(firstWorker, (message) => message.cmd === "makeindex");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  latex.cancel();
  await assert.rejects(canceled, (error) => error.name === "Superseded");
  assert.equal(firstWorker.dead, false, "cancel keeps a worker with an unanswered helper RPC until its deadline");

  let finishReplacementTex;
  FakeWorker.nextTexReplies = [() => new Promise((resolve) => { finishReplacementTex = resolve; })];
  const replacement = latex.compile(tree("main.tex", "replacement compile"));
  const replacementWorker = await untilWorker(firstWorker);
  assert.equal(firstWorker.dead, true, "the orphan's deadline retired the unresponsive worker");
  await untilMessage(replacementWorker, (message) => message.cmd === "tex");
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.equal(replacementWorker.dead, false, "the canceled helper's deadline cannot retire the replacement worker");
  finishReplacementTex({ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} });
  assert.equal((await replacement).ok, true, "the replacement compile survives the canceled helper deadline");
}

latex._testing.inject({ deadlineMs: latex.DEADLINE_MS });

// ============================================================================
// 12. A discarded (canceled) job's result, however late it arrives, never
// replaces a newer job's `lastResult` -- the practical form this guard takes
// in a controller that runs at most one job at a time: generations always
// resolve in order, so the only way an "older" result could ever reach the
// store is a canceled job's background work settling after its successor's.
// ============================================================================
{
  const project = nextProject();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  let releaseStale;
  const staleGate = new Promise((resolve) => {
    releaseStale = resolve;
  });
  const staleWorker = worker();
  const staleMessagesBefore = staleWorker.messages.length;
  staleWorker.texReplies = [
    async () => {
      await staleGate;
      return { status: 0, pdf: PDF, synctex: null, log: "stale", outputs: {} };
    },
  ];
  const stale = latex.compile(tree("main.tex", "stale"));
  await until(() => staleWorker.messages.slice(staleMessagesBefore).some((message) => message.cmd === "tex"));
  latex.cancel(); // `stale` rejects now; its eventual response is discarded
  await assert.rejects(stale, (error) => error.name === "Superseded");

  // The worker survives the cancel, so the fresh job reuses it and waits for
  // the stale reply before it sends anything.
  staleWorker.texReplies = [{ status: 0, pdf: PDF, synctex: null, log: "fresh", outputs: {} }];
  const freshPending = latex.compile(tree("main.tex", "fresh"));
  releaseStale();
  const fresh = await freshPending;
  assert.equal(fresh.ok, true);
  assert.equal(latex.status().lastResult.job.generation, fresh.job.generation);

  releaseStale();
  await tick(5);
  assert.equal(
    latex.status().lastResult.job.generation,
    fresh.job.generation,
    "the late, canceled, older-generation result never became lastResult",
  );
}

// ============================================================================
// 13. A settings change invalidates cached bibliography reuse.
// ============================================================================
{
  const project = nextProject();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  const aux = enc.encode("\\bibdata{refs}\n\\citation{a}\n");
  const undefinedCitation = { status: 0, pdf: PDF, synctex: null, log: "LaTeX Warning: Citation `a' on page 1 undefined on input line 1.", outputs: { "main.aux": aux } };
  const settled = { status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.aux": aux, "main.bbl": enc.encode("BBL-a") } };
  worker().texReplies = [undefinedCitation, settled];
  worker().bibtexReplies = [{ status: 0, bbl: enc.encode("BBL-a"), blg: "" }];
  const t = tree("main.tex", "citing a", { "refs.bib": enc.encode("@book{a,}") });
  const before = await latex.compile(t);
  assert.equal(before.ok, true);
  const bibtexBefore = FakeWorker.totalBibtexCalls;

  // `setSettings` keeps the warm worker; BibTeX calls are still tracked at
  // the class level so this assertion does not depend on which instance runs.
  latex.setSettings({ release: "r1" }); // a settings call is itself the change event; it invalidates reuse

  FakeWorker.nextTexReplies = [undefinedCitation, settled];
  FakeWorker.nextBibtexReplies = [{ status: 0, bbl: enc.encode("BBL-a"), blg: "" }];
  worker().texReplies = [undefinedCitation, settled]; // the existing worker is reused
  worker().bibtexReplies = [{ status: 0, bbl: enc.encode("BBL-a"), blg: "" }];
  const after = await latex.compile(t);
  assert.equal(after.ok, true);
  assert.ok(FakeWorker.totalBibtexCalls > bibtexBefore, "the identical aux was not served from the pre-settings-change cache");
}

// ============================================================================
// Bonus: worker death rejects the active job with an ordinary `failure.kind
// === "init"` result (design requirement 1), then retires and recreates the
// worker lazily rather than leaving the queue stuck behind a dead one.
// ============================================================================
{
  const project = nextProject();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });

  // The project's release is unchanged from the previous scenario, so
  // `ensureWorker` reuses the existing worker instance rather than making a
  // new one -- set the hang directly on it and wait for *this* compile's own
  // `tex` message by counting from where we are now, since its `.messages`
  // history already carries earlier scenarios' traffic.
  const w0 = worker();
  const messagesBefore = w0.messages.length;
  w0.texReplies = [() => new Promise(() => {})]; // never resolves; the crash is what ends it
  const crashing = latex.compile(tree("main.tex", "about to crash"));
  const posted = () => w0.messages.length > messagesBefore && w0.messages.at(-1).cmd === "tex";
  assert.ok(await until(posted), "this compile's own tex command was posted");
  w0.crash("the compiler worker died");
  const crashed = await crashing;
  assert.equal(crashed.ok, false);
  assert.equal(crashed.failure.kind, "init");

  // The dead worker was retired (design requirement 1): the next compile
  // must construct a genuinely new instance, which is exactly what consumes
  // `nextTexReplies`.
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }];
  const recovered = await latex.compile(tree("main.tex", "after recovery"));
  assert.equal(recovered.ok, true);
  assert.notEqual(worker(), w0, "a fresh worker was created lazily rather than reusing the dead one");
}

// A mirror that is not a format 2 release is an operator error, reported as such.
{
  latex.at("/legacy-mirror/");
  latex._testing.inject({ worker: FakeWorker, fetch: async () => jsonResponse({ version: 1, distributions: {} }) });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex", release: null } });
  const result = await latex.compile(tree("main.tex", "source"));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, "resources");
  assert.match(result.failure.message, /only speaks format 2/);
  assert.match(result.failure.message, /make mirror/);
  assert.doesNotMatch(result.failure.message, /undefined/);
}

// ============================================================================
// Warm worker: a settings change keeps it, a cancel orphans its calls instead
// of retiring it, and the compile result carries the engines' timings.
// ============================================================================
{
  const okReply = (extra = {}) => ({ status: 0, pdf: PDF, synctex: null, log: "", outputs: {}, ...extra });
  // Scripts the next tex replies on the live worker, or on the one the next
  // compile creates.
  const script = (replies) => {
    FakeWorker.nextTexReplies = [...replies];
    if (worker()) worker().texReplies = [...replies];
  };
  const texCount = (target) => target.messages.filter((m) => m.cmd === "tex").length;
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, deadlineMs: latex.DEADLINE_MS });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex" } });

  // 1. setSettings followed by a compile reuses the same worker instance.
  script([okReply()]);
  assert.equal((await latex.compile(tree("main.tex", "warm one"))).ok, true);
  FakeWorker.nextTexReplies = null;
  const warm = worker();
  const configuresBefore = warm.messages.filter((m) => m.cmd === "configure").length;
  const previousOnCreate = FakeWorker.onCreate;
  let constructed = 0;
  FakeWorker.onCreate = (instance) => {
    constructed += 1;
    previousOnCreate(instance);
  };
  latex.setSettings({ output: "pdf" });
  script([okReply()]);
  assert.equal((await latex.compile(tree("main.tex", "warm two"))).ok, true);
  FakeWorker.nextTexReplies = null;
  assert.equal(constructed, 0, "a settings change constructs no new worker");
  assert.equal(worker(), warm, "the same worker instance served the compile");
  assert.equal(warm.dead, false, "a settings change does not terminate the worker");
  assert.equal(warm.messages.filter((m) => m.cmd === "configure").length, configuresBefore, "no configure was re-sent");

  // 2. Cancel during an in-flight tex call keeps the worker, rejects the
  // caller at once, and the next compile waits for the orphaned reply.
  let answerOrphan;
  warm.texReplies = [() => new Promise((resolve) => { answerOrphan = () => resolve(okReply()); })];
  const texBefore = texCount(warm);
  const stale = latex.compile(tree("main.tex", "orphaned"));
  const staleOutcome = stale.catch((error) => error);
  assert.ok(await until(() => texCount(warm) > texBefore), "the tex call reached the worker");
  latex.cancel();
  assert.equal((await staleOutcome).name, "Superseded", "the cancelled compile rejects with Superseded");
  assert.equal(warm.dead, false, "cancel does not terminate the worker");
  warm.texReplies = [okReply()];
  const messagesAtCancel = warm.messages.length;
  const next = latex.compile(tree("main.tex", "after the orphan"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(warm.messages.length, messagesAtCancel, "the next compile sends nothing while the orphan is unanswered");
  answerOrphan();
  assert.equal((await next).ok, true);
  assert.equal(warm.messages[messagesAtCancel].cmd, "stage", "the first command after the orphaned reply is stage");
  assert.equal(warm.messages.slice(messagesAtCancel).some((m) => m.cmd === "configure"), false, "the worker was reused without a configure");
  assert.equal(worker(), warm);
  assert.equal(warm.dead, false);
  FakeWorker.onCreate = previousOnCreate;

  // 3. An orphan whose reply never comes gets the worker retired when its
  // timer fires, and the next compile runs on a fresh worker.
  latex._testing.inject({ deadlineMs: 400 });
  FakeWorker.dropNextCommand = "tex";
  const silentBefore = texCount(warm);
  const silent = latex.compile(tree("main.tex", "silent"));
  const silentOutcome = silent.catch((error) => error);
  assert.ok(await until(() => texCount(warm) > silentBefore), "the unanswered tex call reached the worker");
  latex.cancel();
  assert.equal((await silentOutcome).name, "Superseded");
  assert.equal(warm.dead, false, "the worker lives until the orphan's timer fires");
  assert.ok(await until(() => warm.dead, 2000), "the orphan's timer retired the unresponsive worker");
  FakeWorker.nextTexReplies = [okReply()];
  const afterSilence = await latex.compile(tree("main.tex", "after silence"));
  FakeWorker.nextTexReplies = null;
  assert.equal(afterSilence.ok, true);
  assert.notEqual(worker(), warm, "the next compile ran on a fresh worker");
  latex._testing.inject({ deadlineMs: latex.DEADLINE_MS });

  // 4. The result carries timings merged from every tex reply of the job.
  const firstPass = {
    startup: { pdftex: { assetsMs: 1 } },
    passes: [{ kind: "pdftex", phaseTimings: { run: 5 }, bundleStats: { memoHits: 2 } }],
  };
  const secondPass = {
    startup: {},
    passes: [{ kind: "pdftex", phaseTimings: { run: 3 }, bundleStats: null }],
  };
  script([
    okReply({ log: "Rerun to get cross-references right.", timings: firstPass }),
    okReply({ timings: secondPass }),
  ]);
  const timed = await latex.compile(tree("main.tex", "two passes"));
  assert.equal(timed.ok, true);
  assert.deepEqual(timed.timings, {
    startup: { pdftex: { assetsMs: 1 } },
    passes: [...firstPass.passes, ...secondPass.passes],
  }, "startup objects are merged and passes concatenated");
  script([okReply()]);
  assert.equal((await latex.compile(tree("main.tex", "no timings"))).timings, null, "a reply without timings gives null");
  FakeWorker.nextTexReplies = null;
  latex._testing.reset();
}

// ============================================================================
// 15. `worker.js`'s `ensureEngine`, driven directly (not through the
// `FakeWorker` above, which stands in for the whole of `worker.js` and so
// never exercises it): a fake nested engine `Worker` stands in for a real
// engine controller, and this drives worker.js's own section 2.4
// protocol by id, the same way `latex-browser.mjs`'s in-page driver
// does against the real thing. Checks the bundle-mode fan-out --
// every bundle-capable kind receives `loadbundleindex`, and XeTeX alone also
// receives `loadicudata` with the release's ICU table inflated from the
// gzip it ships.
// ============================================================================
{
  const icuPlain = enc.encode("ICU-DATA-FIXTURE");
  const icuGz = new Uint8Array(gzipSync(Buffer.from(icuPlain)));
  const fmtPlain = enc.encode("XETEX-FORMAT-FIXTURE");
  const fmtGz = new Uint8Array(gzipSync(Buffer.from(fmtPlain)));

  async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  const BASE = "https://mirror.example/mirror/latex/rel1/";
  const bundlesIndexBytes = enc.encode(JSON.stringify({ bundles: {}, files: {} }));
  const workerBytes = enc.encode("var Module = self.Module = {}; ");
  const resolverEvidenceBytes = enc.encode("self.__resolverEvidenceLoaded = true;");

  const files = {
    "bundles/bundles.json": { url: "bundles/bundles.json", sha256: await sha256Hex(bundlesIndexBytes), size: bundlesIndexBytes.length },
    "xetex.fmt.gz": { url: "xetex.fmt.gz", sha256: await sha256Hex(fmtGz), size: fmtGz.length },
    "icudt68l.dat.gz": { url: "icudt68l.dat.gz", sha256: await sha256Hex(icuGz), size: icuGz.length },
    "xetex-resolver-evidence.js": { url: "xetex-resolver-evidence.js", sha256: await sha256Hex(resolverEvidenceBytes), size: resolverEvidenceBytes.length },
  };
  for (const name of ["xetex.worker.js", "dvipdfm.worker.js", "bibtex.worker.js", "pdftex.worker.js"]) {
    files[name] = { url: name, sha256: await sha256Hex(workerBytes), size: workerBytes.length };
  }
  const release = {
    format: 2,
    id: "rel1",
    digest: "c".repeat(64),
      bundles: { index: "bundles/bundles.json", sha256: await sha256Hex(bundlesIndexBytes) },
    engines: {
      xetex: { worker: "xetex.worker.js", files: ["xetex.worker.js"], format: "xetex.fmt.gz", icu: "icudt68l.dat.gz" },
      dvipdfm: { worker: "dvipdfm.worker.js", files: ["dvipdfm.worker.js"] },
      bibtex: { worker: "bibtex.worker.js", files: ["bibtex.worker.js"] },
      pdftex: { worker: "pdftex.worker.js", files: ["pdftex.worker.js"] },
    },
    files,
  };

  const engineWorkers = [];
  class FakeEngineWorker {
    constructor(url) {
      this.url = String(url);
      this.messages = [];
      this.host = null;
      this.onmessage = null;
      this.onerror = null;
      this.dead = false;
      engineWorkers.push(this);
      // Emscripten's postRun: the one reply every real controller sends with
      // no `cmd`, meaning the engine finished starting (driver.js's own
      // header note). Queued so it fires only after `worker.onmessage` is
      // assigned, matching a real Worker's genuine asynchrony.
      queueMicrotask(() => this.onmessage?.({ data: { result: "ok" } }));
    }
    postMessage(message) {
      if (this.dead) throw new Error("posted to a terminated fake engine worker");
      // The engine host takes the first message and the engine never sees it.
      if (message.librepaperEngineHost) {
        this.host = message.librepaperEngineHost;
        return;
      }
      this.messages.push(message);
      queueMicrotask(() => {
        if (this.dead) return;
        const reply = (extra) => this.onmessage?.({ data: extra });
        if (typeof message.cmd === "string" && message.cmd.startsWith("compile")) {
          return reply({ cmd: "compile", result: "ok" });
        }
        switch (message.cmd) {
          case "settexliveurl":
            return; // no controller replies to this one
          case "readfile":
            return reply({
              cmd: "readfile",
              result: "ok",
              data: message.url && message.url.endsWith(".aux") ? "\\relax\n" : null,
            });
          default:
            return reply({ cmd: message.cmd, result: "ok" });
        }
      });
    }
    terminate() {
      this.dead = true;
    }
  }

  const previousSelf = globalThis.self;
  const previousWorker = globalThis.Worker;
  const previousFetch = globalThis.fetch;
  globalThis.self = globalThis;
  globalThis.Worker = FakeEngineWorker;
  globalThis.fetch = async (url) => {
    const key = typeof url === "string" ? url : url.toString();
    if (key === new URL(release.bundles.index, BASE).href) return new Response(bundlesIndexBytes, { status: 200 });
    if (key === new URL(files["xetex.fmt.gz"].url, BASE).href) return new Response(fmtGz, { status: 200 });
    if (key === new URL(files["icudt68l.dat.gz"].url, BASE).href) return new Response(icuGz, { status: 200 });
    if (key === new URL(files["xetex-resolver-evidence.js"].url, BASE).href) return new Response(resolverEvidenceBytes, { status: 200 });
    const workerFile = Object.values(files).find((file) => file.url && new URL(file.url, BASE).href === key);
    if (workerFile) return new Response(workerBytes, { status: 200 });
    return new Response(null, { status: 404 });
  };

  await import("../../src/lib/latex/worker.js?ensure-engine-check"); // registers self.onmessage as a side effect

  let seq = 0;
  const pending = new Map();
  const outerOnMessage = globalThis.self.onmessage;
  globalThis.self.postMessage = (msg) => {
    if (!msg || msg.id === undefined) return; // unsolicited progress/downloading, not awaited here
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    msg.failed ? waiter.reject(new Error(msg.failed)) : waiter.resolve(msg);
  };
  function send(cmd, extra) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      outerOnMessage({ data: Object.assign({ id, cmd }, extra || {}) });
    });
  }

  try {
    await send("configure", { base: BASE, release });
    await send("stage", { engine: "xelatex", tree: { main: "main.tex", texts: { "main.tex": "x" } }, generated: {} });

    const xetexWorker = engineWorkers.find((w) => w.messages.some((m) => m.cmd === "loadicudata"));
    const dvipdfmWorker = engineWorkers.find((w) => w.messages.some((m) => m.cmd === "loadbundleindex") && w !== xetexWorker);
    assert.ok(xetexWorker, "a fake xetex engine worker was created");
    assert.ok(dvipdfmWorker, "a fake dvipdfm engine worker was created");

    const xetexCmds = xetexWorker.messages.map((m) => m.cmd);
    assert.ok(xetexCmds.includes("loadbundleindex"), "the bundled xetex worker received loadbundleindex");
    assert.ok(xetexCmds.includes("loadicudata"), "the bundled xetex worker also received loadicudata");
    const icuMessage = xetexWorker.messages.find((m) => m.cmd === "loadicudata");
    assert.deepEqual(
      new Uint8Array(icuMessage.data),
      icuPlain,
      "the ICU bytes sent to the worker were inflated from the release's icudt68l.dat.gz fixture",
    );

    const dvipdfmCmds = dvipdfmWorker.messages.map((m) => m.cmd);
    assert.ok(dvipdfmCmds.includes("loadbundleindex"), "the bundled dvipdfm worker received loadbundleindex too");
    assert.ok(!dvipdfmCmds.includes("loadicudata"), "loadicudata is XeTeX-only");

    // BibTeX, through worker.js's own `bibtex` command: reads the primary
    // (xetex) engine's staged .aux, then lazily creates the bibtex engine.
    await send("bibtex", { stem: "main", eight: false });
    // Engine loaders are verified first and then assembled into opaque blob
    // workers. The original mirror URL must never be handed to a nested
    // executable worker after verification.
    const bibtexWorker = engineWorkers.find((w) => w !== xetexWorker && w !== dvipdfmWorker && w.host?.source?.startsWith("blob:"));
    assert.ok(bibtexWorker, "a fake bibtex engine worker was created from verified bytes");
    for (const w of engineWorkers) {
      assert.match(w.url, /engine-host\.js$/, "every engine starts in the same-origin host");
      assert.ok(w.host.imports && w.host.assets, "the host is told which scripts and assets are verified");
    }
    assert.ok(
      bibtexWorker.messages.map((m) => m.cmd).includes("loadbundleindex"),
      "the bundled bibtex worker received loadbundleindex",
    );

    // LuaTeX is bundle capable, but this fake release lists no `engines.luatex`:
    // selecting it must fail cleanly rather than start a worker.
    const luatexFailure = await send("stage", {
      engine: "lualatex",
      tree: { main: "main.tex", texts: { "main.tex": "x" } },
      generated: {},
    }).catch((error) => error);
    assert.ok(luatexFailure instanceof Error, "selecting LuaTeX rejects rather than succeeding");
    assert.match(luatexFailure.message, /has no luatex engine/);

    await send("retire", {});
  } finally {
    globalThis.self = previousSelf;
    globalThis.Worker = previousWorker;
    globalThis.fetch = previousFetch;
  }
  console.log("latex worker/ensureEngine: bundle-mode fan-out, XeTeX ICU data and LuaTeX rejection checked");
}

// ============================================================================
// 16. `worker.js`'s `configure` refuses a release this build cannot
// compile against, rather than silently falling to a per-file path that no
// longer exists: a release with no `bundles` at all ("this mirror predates
// bundled releases"), and a release whose `format` is not 2 (naming the
// format it got).
// ============================================================================
{
  const previousSelf = globalThis.self;
  globalThis.self = globalThis;
  await import("../../src/lib/latex/worker.js?configure-reject-check");
  let seq = 0;
  const pending = new Map();
  const outerOnMessage = globalThis.self.onmessage;
  globalThis.self.postMessage = (msg) => {
    if (!msg || msg.id === undefined) return;
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    msg.failed ? waiter.reject(new Error(msg.failed)) : waiter.resolve(msg);
  };
  function send(cmd, extra) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      outerOnMessage({ data: Object.assign({ id, cmd }, extra || {}) });
    });
  }

  try {
    const noBundles = await send("configure", {
      base: "https://mirror.example/mirror/",
      release: { format: 2, id: "rel-old", engines: {} },
    }).catch((error) => error);
    assert.ok(noBundles instanceof Error, "a release with no bundles is refused");
    assert.match(noBundles.message, /predates bundled releases/);

    const wrongFormat = await send("configure", {
      base: "https://mirror.example/mirror/",
      release: { format: 1, id: "rel1", engines: {}, bundles: { index: "bundles/bundles.json" } },
    }).catch((error) => error);
    assert.ok(wrongFormat instanceof Error, "an unsupported release format is refused");
    assert.match(wrongFormat.message, /format 1/);
    assert.match(wrongFormat.message, /format 2/);
  } finally {
    globalThis.self = previousSelf;
  }
  console.log("latex worker/configure: a bundle-less release and a wrong release format are both refused");
}

latex._testing.reset();
console.log("latex controller: queue, bibliography reuse, routing and lifecycle checks passed");

// On a release without LuaTeX, an explicitly chosen LuaLaTeX says the compiler
// does not include LuaTeX --
// not that "this release" does not, which would imply a later one might --
// and downloads no engine to find out.
{
  latex._testing.inject({ worker: FakeWorker, fetch: async () => jsonResponse(RELEASE) });
  latex.configure({ project: nextProject(), settings: { engine: 'lualatex', release: 'r1' } });
  const result = await latex.compile(tree('main.tex', 'LuaLaTeX selection'));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'unsupported');
  assert.match(result.failure.message, /does not include LuaTeX/);
  assert.match(result.failure.message, /pdfLaTeX or XeLaTeX/);
  assert.equal(result.attempts.length, 0);
  latex._testing.reset();
}

// Releases that ship Biber use it without probing local LibrePaper.
{
  const browserRelease = structuredClone(RELEASE);
  browserRelease.engines.biber = { worker: 'biber.worker.js' };
  let runs = 0;
  const browserBiber = { async runBiber(request, { signal, release }) {
    assert.equal(signal.aborted, false);
    assert.ok(release.engines.biber);
    runs++;
    return { ok: true, bbl: enc.encode('BROWSER-BBL'), blg: '', tool: { backend: 'browser', version: '2.22' } };
  } };
  const fetched = [];
  const fetch = async url => { fetched.push(String(url)); return jsonResponse(browserRelease); };
  latex._testing.reset();
  latex._testing.inject({ worker: FakeWorker, fetch, biber: browserBiber,
  });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  const bcf = enc.encode('<bcf:controlfile version="3.11"><bcf:datasource>refs.bib</bcf:datasource></bcf:controlfile>');
  FakeWorker.nextTexReplies = [
    { status: 0, pdf: PDF, log: 'Please (re)run Biber', outputs: { 'main.bcf': bcf } },
    { status: 0, pdf: PDF, log: '', outputs: { 'main.bcf': bcf, 'main.bbl': enc.encode('BROWSER-BBL') } },
  ];
  const input = tree('main.tex', 'citations', { 'refs.bib': enc.encode('@book{a,}') });
  const first = await latex.compile(input);
  assert.equal(first.ok, true);
  assert.equal(first.provenance.bibliography, 'browser-biber');
  assert.equal(runs, 1);
  assert.ok(fetched.every(url => !url.includes('/api/config')));
  worker().texReplies = [{ status: 0, pdf: PDF, log: 'Please (re)run Biber', outputs: { 'main.bcf': bcf } }];
  const second = await latex.compile(tree('main.tex', 'prose edit', input.assets));
  assert.equal(second.ok, true);
  assert.equal(second.provenance.bibliography, 'browser-biber');
  assert.equal(runs, 1, 'same bibliography inputs reuse the Biber cache');

  // TeX can reuse a BBL without noticing that its source .bib changed.
  // The controller must compare the bibliography inputs even without a
  // rerun warning, then typeset the newly generated BBL.
  latex._testing.inject({ biber: { async runBiber() {
    runs++;
    return { ok: true, bbl: enc.encode('UPDATED-BBL'), blg: '', tool: { backend: 'browser', version: '2.22' } };
  } } });
  worker().texReplies = [
    { status: 0, pdf: PDF, log: '', outputs: { 'main.bcf': bcf, 'main.bbl': enc.encode('BROWSER-BBL') } },
    { status: 0, pdf: PDF, log: '', outputs: { 'main.bcf': bcf, 'main.bbl': enc.encode('UPDATED-BBL') } },
  ];
  const changed = await latex.compile(tree('main.tex', 'prose edit', { 'refs.bib': enc.encode('@book{a,title={Changed}}') }));
  assert.equal(changed.ok, true);
  assert.equal(runs, 2, 'a bibliography edit reruns Biber without a TeX warning');
  assert.equal(worker().texReplies.length, 1, 'the updated BBL is typeset in another pass');

  let aborted = false;
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  latex._testing.inject({ biber: { runBiber(_request, { signal }) {
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('canceled', 'AbortError')); }, { once: true }));
  } } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: 'Please (re)run Biber', outputs: { 'main.bcf': bcf } }];
  const pending = latex.compile(input);
  const rejected = pending.catch(e => e);
  assert.ok(await until(() => latex.status().phase === 'browser-biber'));
  await tick(5);
  latex.cancel();
  assert.equal((await rejected).name, 'Superseded');
  assert.equal(aborted, true);
  // A cancelled run is the one that never reaches the resolution that writes
  // a terminal phase, so cancelling has to write one itself. The preview pane
  // reads 'loading'/'compiling'/'browser-biber' as "still compiling", and a
  // busy phase left behind here is what made that indicator outlive every
  // compile in the session.
  assert.ok(
    !['loading', 'compiling', 'browser-biber'].includes(latex.status().phase),
    'a cancelled job leaves a quiet phase behind',
  );
  assert.equal(latex.status().phase, 'ready', 'namely what the last finished compile said');
  latex._testing.reset();
  console.log('latex controller: release-provided Biber, cache reuse, provenance, and cancellation checked');
}

// A document that is only a bibliography has no pages until its
// helper has run: the first TeX pass prints "No pages of output." and writes
// no PDF, and the helper must still run before the document is judged.
{
  const bcf = enc.encode('<bcf:controlfile version="3.11"><bcf:datasource>refs.bib</bcf:datasource></bcf:controlfile>');
  const noPages = { status: 0, pdf: null, synctex: null, log: 'No pages of output.\nPlease (re)run Biber on the file: main', outputs: { 'main.bcf': bcf } };
  const biberRuns = { count: 0 };
  const bibliographyOnly = {
    async runBiber() {
      biberRuns.count += 1;
      return { ok: true, bbl: enc.encode('ONLY-BBL'), blg: '', tool: { backend: 'browser', version: '2.22' } };
    },
  };

  // a. Biber runs, then the second pass typesets the PDF.
  // LuaTeX words "no pages" differently from pdfTeX and XeTeX.
  for (const message of ['No pages of output.', 'warning  (pdf backend): no pages of output.']) {
    biberRuns.count = 0;
    latex._testing.reset();
    latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, biber: bibliographyOnly });
    latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
    let passes = 0;
    FakeWorker.nextTexReplies = [
      async () => (passes++ === 0 ? { ...noPages, log: noPages.log.replace('No pages of output.', message) } : { status: 0, pdf: PDF, synctex: null, log: '', outputs: { 'main.bcf': bcf, 'main.bbl': enc.encode('ONLY-BBL') } }),
    ];
    const onlyBib = await latex.compile(tree('main.tex', '\\nocite{*}\\printbibliography', { 'refs.bib': enc.encode('@book{a,}') }));
    assert.equal(onlyBib.ok, true, 'a bibliography-only document compiles');
    assert.equal(onlyBib.provenance.bibliography, 'browser-biber');
    assert.equal(biberRuns.count, 1, 'Biber ran once for the missing bibliography');
    assert.equal(passes, 2, 'the PDF comes from the pass after Biber');
  }

  // b. Biber runs, but TeX never produces a PDF: the failure is reported and the loop ends.
  latex._testing.reset();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, biber: bibliographyOnly });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  let stuckPasses = 0;
  FakeWorker.nextTexReplies = [async () => { stuckPasses++; return noPages; }];
  const stuck = await latex.compile(tree('main.tex', '\\nocite{*}\\printbibliography', { 'refs.bib': enc.encode('@book{a,}') }));
  assert.equal(stuck.ok, false, 'a document that never gets pages fails');
  assert.equal(stuck.failure.kind, 'tex');
  assert.ok(stuckPasses <= 8, 'the pass loop terminates');

  // c. A plain document with no helper: one TeX pass, then a failure.
  latex._testing.reset();
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  let plainPasses = 0;
  FakeWorker.nextTexReplies = [async () => { plainPasses++; return { status: 0, pdf: null, synctex: null, log: 'No pages of output.', outputs: {} }; }];
  const plain = await latex.compile(tree('main.tex', 'Nothing to typeset'));
  assert.equal(plain.ok, false, 'a plain document with no pages fails');
  assert.equal(plain.failure.kind, 'tex');
  assert.equal(plainPasses, 1, 'exactly one TeX pass ran');
  latex._testing.reset();
  console.log('latex controller: bibliography-only documents run their helper before failing');
}

// A LuaTeX-only document is detected as LuaLaTeX. On a release without LuaTeX
// that reports the unavailable message and runs no pass.
{
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project: nextProject(), settings: { engine: 'auto', release: 'r1' } });
  const result = await latex.compile(tree('main.tex', '\\directlua{tex.print(1)}'));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'unsupported');
  assert.match(result.failure.message, /does not include LuaTeX/);
  assert.equal(result.attempts.length, 0);
  latex._testing.reset();
}

// Forced onto pdfLaTeX, a document that needs LuaTeX fails on an undefined
// control sequence. The reader is told what the document needs, not which
// macro the wrong engine choked on: LuaTeX is missing from this release.
{
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  FakeWorker.nextTexReplies = [
    { status: 1, pdf: null, synctex: null, log: '! Undefined control sequence.\nl.3 \\directlua\n', outputs: {} },
  ];
  const result = await latex.compile(tree('main.tex', '\\directlua{tex.print(1)}'));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'unsupported');
  assert.match(result.failure.message, /needs LuaTeX/);
  // The engine's own log and diagnostics survive; only the headline changes.
  assert.match(result.log, /Undefined control sequence/);
  latex._testing.reset();
}

// The same forced build on a release that has LuaTeX points at the setting.
{
  const withLuatex = async () => jsonResponse({ ...RELEASE, engines: { luatex: {} } });
  latex._testing.inject({ worker: FakeWorker, fetch: withLuatex });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  FakeWorker.nextTexReplies = [
    { status: 1, pdf: null, synctex: null, log: '! Undefined control sequence.\nl.3 \\directlua\n', outputs: {} },
  ];
  const result = await latex.compile(tree('main.tex', '\\directlua{tex.print(1)}'));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'unsupported');
  assert.match(result.failure.message, /needs LuaLaTeX/);
  latex._testing.reset();
}

// A helper failure after TeX has produced a PDF is diagnostic degradation,
// not a reason to replace the usable document with a failure page.
{
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project: nextProject(), settings: { engine: "pdflatex", release: "r1" } });
  const scripted = [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: { "main.idx": enc.encode("index") } }];
  FakeWorker.nextTexReplies = scripted;
  if (worker()) worker().texReplies = scripted;
  const result = await latex.compile(tree("main.tex", "\\printindex"));
  assert.equal(result.ok, true, JSON.stringify(result.failure));
  assert.deepEqual([...result.pdf], [...PDF]);
  assert.equal(result.attempts.some((attempt) => attempt.stage === "makeindex" && !attempt.ok), true);
  latex._testing.reset();
}

// Shell-escape is named as the reason, with the packages that need it.
{
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  latex.configure({ project: nextProject(), settings: { engine: 'pdflatex', release: 'r1' } });
  FakeWorker.nextTexReplies = [
    { status: 1, pdf: null, synctex: null, log: '! Package minted Error: You must invoke LaTeX with the -shell-escape flag.\n', outputs: {} },
  ];
  const result = await latex.compile(tree('main.tex', '\\usepackage{minted}'));
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'unsupported');
  assert.match(result.failure.message, /run another program \(shell-escape\)/);
  assert.match(result.failure.message, /minted/);
  latex._testing.reset();
}

// ============================================================================
// 0. ensureProject: a document with no LaTeX session (Org exported to PDF)
// gets one, and a configured project is never replaced mid-compile. It runs on
// its own copy of the module, which has no project yet, so the scenarios above
// neither feed it a project nor share its worker.
// ============================================================================
{
  const ensure = await import("../../src/lib/latex.js?ensure-project");
  ensure._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  const first = nextProject();
  ensure.ensureProject(first);
  const unconfigured = await ensure.compile(tree("main.tex", "org export"));
  assert.equal(unconfigured.ok, true, JSON.stringify(unconfigured.failure));

  // A running compile survives a second ensureProject: a replacement would
  // cancel it with "Superseded".
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  worker().texReplies = [
    async () => {
      await gate;
      return { status: 0, pdf: PDF, synctex: null, log: "", outputs: {} };
    },
  ];
  const running = ensure.compile(tree("main.tex", "still running"));
  await untilMessage(worker(), (m) => m.cmd === "tex");
  ensure.ensureProject(nextProject());
  release();
  const kept = await running;
  assert.equal(kept.ok, true, JSON.stringify(kept.failure));
  ensure._testing.reset();
}

// ============================================================================
// Build steps: a recorder passed to `compile` sees the engine, staging and every
// pass, each pass with its own log, and a timeout ends the running step.
// ============================================================================
{
  const { startBuild } = await import("../../src/lib/build-steps.js");
  const { m } = await import("../../src/lib/paraglide/messages.js");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const STEP = 300;
  const rerunLog = "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.";
  const start = (limits, script) => {
    latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, ...limits });
    latex.configure({ project: nextProject(), settings: { engine: "pdflatex", release: "r1" } });
    latex._testing.retireWorker();
    FakeWorker.nextTexReplies = script;
  };

  start({ stepMs: STEP, deadlineMs: 10_000 }, [
    { status: 0, pdf: PDF, synctex: null, log: rerunLog, outputs: {} },
    { status: 0, pdf: PDF, synctex: null, log: "second", outputs: {} },
  ]);
  const build = startBuild("latex");
  const done = await latex.compile(tree("main.tex", "two passes"), { steps: build });
  assert.equal(done.ok, true, JSON.stringify(done.failure));
  const steps = build.list();
  assert.deepEqual(steps.map((step) => step.kind), ["engine", "stage", "pass", "pass"]);
  assert.ok(steps.every((step) => step.status === "done"));
  const passes = steps.filter((step) => step.kind === "pass");
  assert.deepEqual(passes.map((step) => step.label), [m.latex_step_pass({ count: 1 }), m.latex_step_pass({ count: 2 })]);
  assert.equal(passes[0].reason, m.latex_step_reason_rerun(), "pass 1 says why another pass follows");
  assert.equal(passes[1].reason, "", "the last pass has no follow-up reason");
  assert.equal(passes[0].log, rerunLog);
  assert.equal(passes[0].logName, "main-pass-1.log");
  assert.equal(passes[1].log, "second");
  assert.equal(passes[1].logName, "main.log");
  build.finish();

  // A compile with no recorder is unaffected.
  start({ stepMs: STEP, deadlineMs: 10_000 }, [{ status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }]);
  assert.equal((await latex.compile(tree("main.tex", "no recorder"))).ok, true);

  // A pass that outlives the step limit ends "timeout".
  start({ stepMs: STEP, deadlineMs: 10_000 }, [async () => { await sleep(STEP * 2); return { status: 0, pdf: PDF, synctex: null, log: "", outputs: {} }; }]);
  const slowBuild = startBuild("latex");
  const timedOut = await latex.compile(tree("main.tex", "timeout"), { steps: slowBuild });
  assert.equal(timedOut.failure?.kind, "timeout");
  const slowSteps = slowBuild.list();
  assert.equal(slowSteps.at(-1).kind, "pass");
  assert.equal(slowSteps.at(-1).status, "timeout");
  assert.ok(slowSteps.every((step) => step.status !== "running"), "nothing is left running");
  slowBuild.finish();

  latex._testing.retireWorker();
  latex._testing.inject({ stepMs: latex.STEP_MS, deadlineMs: latex.DEADLINE_MS });
}

// Preview cancellation retires an orphaned TeXyoN viewport tail. A running
// exact TeXyoN export keeps the same worker during preference changes.
{
  latex._testing.reset();
  let tailPending = false;
  let cancellations = 0;
  let releaseExport;
  const reply = { ok: true, pdf: PDF };
  latex._testing.inject({ texyon: {
    async compile(_input, { texyonPreview }) {
      if (texyonPreview) {
        tailPending = true;
        return reply;
      }
      return new Promise((resolve) => { releaseExport = () => resolve(reply); });
    },
    cancel() { cancellations += 1; tailPending = false; },
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon" } });
  const input = tree("main.tex", "document");
  await latex.compile(input, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  await tick();
  assert.equal(tailPending, true);
  latex.cancelPreview();
  await tick();
  assert.equal(tailPending, false);

  const exported = latex.compile(input, { exact: true }).catch((error) => error);
  assert.ok(await until(() => releaseExport));
  const before = cancellations;
  latex.setSettings({ engine: "pdflatex" });
  latex.cancelPreview();
  await tick();
  releaseExport();
  assert.equal((await exported).ok, true);
  assert.equal(cancellations, before);
  latex._testing.reset();
}

// TeXyoN receives helpers from XeLaTeX once, then reuses them while typing.
{
  latex._testing.reset();
  const received = [];
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async (input) => { received.push(input); return { ok: true, pdf: PDF }; },
    cancel() {},
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon", release: "r1" } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: "", outputs: { "main.bbl": enc.encode("generated bibliography") } }];
  const original = tree("main.tex", "\\bibliography{refs}\\cite{entry}");
  original.texts["refs.bib"] = "@book{entry,title={Example}}";
  const first = await latex.compile(original, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  const helperWorker = worker();
  const passes = helperWorker.messages.filter(message => message.cmd === "tex").length;
  assert.ok(passes > 0);
  assert.equal(received[0].texts["main.bbl"], "generated bibliography");
  assert.equal(first.compiledTree, original);
  assert.equal(original.texts["main.bbl"], undefined);
  const edited = { ...original, texts: { ...original.texts, "main.tex": original.texts["main.tex"] + " typing" } };
  const second = await latex.compile(edited, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  assert.equal(helperWorker.messages.filter(message => message.cmd === "tex").length, passes);
  assert.equal(received[1].texts["main.bbl"], "generated bibliography");
  assert.equal(second.compiledTree, edited);
  latex._testing.reset();
}

// A browser PDF export keeps its requested tree when a preview queues behind
// it. Exercise exportFile -> renderers.render -> latex.compile as one path.
{
  latex._testing.reset();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch });
  const project = nextProject();
  latex.configure({ project, settings: { engine: "pdflatex", release: "r1" } });
  FakeWorker.nextTexReplies = [async (message) => {
    calls += 1;
    const staged = worker().staged.at(-1).tree.texts[message.main];
    if (calls === 1) await gate;
    return { status: 0, pdf: enc.encode(`%PDF:${staged}`), synctex: null, log: `ok:${staged}`, outputs: {} };
  }];
  const a = tree("main.tex", "A");
  const b = tree("main.tex", "B");
  const c = tree("main.tex", "C");
  const previous = worker();
  const first = latex.compile(a);
  const active = await untilWorker(previous);
  await untilMessage(active, (message) => message.cmd === "tex");
  let exportRenderStarted = false;
  const renderExport = (...args) => {
    exportRenderStarted = true;
    return render(...args);
  };
  const exported = exportFile({ target: "pdf", format: "latex", tree: b, title: "Paper", slug: "paper", project, render: renderExport, compiler: () => true });
  assert.ok(await until(() => exportRenderStarted), "the export reached the renderer");
  const preview = render(c, "Paper", { format: "pdf", project });
  release();
  await first;
  const file = await exported;
  await preview;
  assert.deepEqual(new Uint8Array(await file.blob.arrayBuffer()), enc.encode("%PDF:B"), "the exported PDF contains the exact requested tree");
  assert.deepEqual(worker().staged.map((message) => message.tree.texts["main.tex"]), ["A", "B", "C"], "export and preview each compile their own queued snapshot");
  latex._testing.reset();
}

// Helper discovery follows the selected entry, including nested inputs.
{
  const input = { main: "main.tex", texts: {
    "main.tex": "\\input{chapter}",
    "chapter.tex": "Plain text.",
    "unused.tex": "\\bibliography{unused}\\makeindex",
  } };
  assert.equal(latex.texyonHelperInputs(input).bibliography, false);
  assert.equal(latex.texyonHelperInputs(input).index, false);
  input.texts["chapter.tex"] = "\\bibliography{refs}\\makeindex";
  assert.equal(latex.texyonHelperInputs(input).bibliography, true);
  assert.equal(latex.texyonHelperInputs(input).index, true);
}

// Refreshing helper outputs must not stage a previously generated bibliography.
{
  latex._testing.reset();
  const received = [];
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async input => { received.push(input); return { ok: true, pdf: PDF }; }, cancel() {},
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon", release: "r1" } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: "", outputs: { "main.bbl": enc.encode("old bibliography") } }];
  const input = tree("main.tex", "\\bibliography{refs}\\cite{entry}");
  input.texts["refs.bib"] = "@book{entry,title={Old}}";
  await latex.compile(input);
  const helper = worker();
  input.texts["refs.bib"] = "@book{entry,title={New}}";
  helper.texReplies = [{ status: 0, pdf: PDF, log: "", outputs: { "main.bbl": enc.encode("new bibliography") } }];
  const refreshed = await latex.compile(input);
  assert.equal(refreshed.ok, true);
  assert.equal(received.at(-1).texts["main.bbl"], "new bibliography");
  const stages = helper.messages.filter(message => message.cmd === "stage");
  assert.ok(stages.length >= 2);
  assert.deepEqual(stages.at(-1).generated, {});
  latex._testing.reset();
}

// Source hints can describe literal examples without producing helper output.
{
  latex._testing.reset();
  const received = [];
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async input => { received.push(input); return { ok: true, pdf: PDF }; }, cancel() {},
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon", release: "r1" } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: "", outputs: {} }];
  const input = tree("main.tex", "\\begin{verbatim}\\bibliography{refs}\\end{verbatim}");
  const result = await latex.compile(input);
  assert.equal(result.ok, true);
  assert.equal(received[0].texts["main.bbl"], undefined);
  assert.equal(latex.status().engine, "texyon");
  assert.equal(latex.status().release, null);
  latex._testing.reset();
}

// A manual compile discovers bibliography output introduced by a project class.
{
  latex._testing.reset();
  const received = [];
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async input => { received.push(input); return { ok: true, pdf: PDF }; }, cancel() {},
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon", release: "r1" } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: "", outputs: { "main.bbl": enc.encode("indirect bibliography") } }];
  const input = tree("main.tex", "\\documentclass{custom}\\begin{document}Body\\end{document}");
  input.texts["custom.cls"] = "\\LoadClass{article}\\AtEndDocument{\\bibliography{refs}}";
  const result = await latex.compile(input, { manual: true });
  assert.equal(result.ok, true);
  assert.equal(received[0].texts["main.bbl"], "indirect bibliography");
  await latex.compile(input, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  assert.equal(received.at(-1).texts["main.bbl"], "indirect bibliography");
  input.texts["main.bbl"] = "authored bibliography";
  await latex.compile(input, { texyonPreview: { viewport: [0, 1], onTail() {} } });
  assert.equal(received.at(-1).texts["main.bbl"], "authored bibliography");
  latex._testing.reset();
}


// An unrelated bibliography file does not require a helper compiler.
{
  latex._testing.reset();
  latex._testing.inject({ texyon: { compile: async () => ({ ok: true, pdf: PDF }), cancel() {} },
    fetch() { throw new Error("unrelated bibliography must not load XeLaTeX"); } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon" } });
  const input = tree("main.tex", "Plain document");
  input.texts["unused.bib"] = "@book{unused,title={Unused}}";
  const result = await latex.compile(input, { manual: true });
  assert.equal(result.ok, true);
  latex._testing.reset();
}

// Ordinary macros do not create a dependency on the helper compiler.
{
  latex._testing.reset();
  latex._testing.inject({ texyon: { compile: async () => ({ ok: true, pdf: PDF }), cancel() {} },
    fetch() { throw new Error("ordinary macros must not load XeLaTeX"); } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon" } });
  const input = tree("main.tex", "\\newcommand{\\name}{Example} Plain document");
  assert.equal((await latex.compile(input, { manual: true })).ok, true);
  latex._testing.reset();
}

// Removing an authored output changes the required helper extensions.
{
  latex._testing.reset();
  const received = [];
  latex._testing.inject({ worker: FakeWorker, fetch: fakeFetch, texyon: {
    compile: async input => { received.push(input); return { ok: true, pdf: PDF }; }, cancel() {},
  } });
  latex.configure({ project: nextProject(), settings: { engine: "texyon", release: "r1" } });
  FakeWorker.nextTexReplies = [{ status: 0, pdf: PDF, log: "", outputs: { "main.bbl": enc.encode("regenerated bibliography"), "main.ind": enc.encode("generated index") } }];
  const input = tree("main.tex", "\\bibliography{refs}\\makeindex\\index{entry}");
  input.texts["main.bbl"] = "authored bibliography";
  assert.equal((await latex.compile(input, { manual: true })).ok, true);
  delete input.texts["main.bbl"];
  assert.equal((await latex.compile(input, { texyonPreview: { viewport: [0, 1], onTail() {} } })).ok, true);
  assert.equal(received.at(-1).texts["main.bbl"], "regenerated bibliography");
  latex._testing.reset();
}
