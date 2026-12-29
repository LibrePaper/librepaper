// The Quarto preview against a stand-in Q2 worker: what Visual gets when saved
// results cannot be placed, and what ends or gives up on a slow or hung render.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

const module = source => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
const q2Stub = `
  const ok = () => ({ success: true });
  export default async function load() {}
  export function init() {}
  export { ok as vfs_clear, ok as vfs_add_file, ok as vfs_add_binary_file, ok as vfs_remove_file, ok as vfs_set_runtime_metadata };
  export const provenance_begin = () => {};
  export const provenance_finish = () => new Uint32Array();
  export const provenance_paths = () => "[]";
  export const render_page_in_project = async () => ({ success: true, html: "<p>page</p>" });
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "/pkg/wasm_quarto_hub_client.js") return module(q2Stub);
    if (specifier === "./csl-cache.js") return module("export const styles = new Map();");
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith("/compiler-visual/q2.js")) return loaded;
    return { ...loaded, source: String(loaded.source).replace("import.meta.env?.LP_Q2_WORKER", '"/q2-preview-worker.js"') };
  },
});

const workers = [];
globalThis.location = new URL("https://app.invalid/");
globalThis.Worker = class {
  posts = [];
  terminated = false;
  constructor() { workers.push(this); }
  postMessage(message) { this.posts.push(message); }
  terminate() { this.terminated = true; }
  send(data) { this.onmessage({ data }); }
  answer(html = "<p>page</p>", post = this.posts.at(-1)) {
    this.send({ id: post.id, result: { html, records: new Uint32Array(), paths: [] } });
  }
};

const { q2Draft, q2Page, q2PreviewDraft, Q2_WAIT_MS } = await import("../../src/lib/compiler-visual/q2.js");
const { rendererReady, rendererRequest } = await import("../../src/lib/renderer-client.js");

async function until(condition) {
  // By the clock, not by turns: hashing runs off the event loop, and a busy
  // machine takes many turns to finish it. Some tests mock setTimeout.
  const deadline = performance.now() + 10_000;
  while (!condition() && performance.now() < deadline) await new Promise(setImmediate);
  assert.ok(condition());
}
const posted = count => until(() => workers.reduce((sum, worker) => sum + worker.posts.length, 0) >= count);
const posts = () => workers.reduce((sum, worker) => sum + worker.posts.length, 0);
const drop = () => workers.at(-1)?.onerror({});
const tree = (text, extra = {}) => ({ main: "paper.qmd", texts: { "paper.qmd": text }, ...extra });

const unplaceable = {
  "a hidden labelled chunk": tree("```{r}\n#| label: fig-a\n#| echo: false\nplot(1)\n```\n", {
    quartoResults: { cells: [{ label: "fig-a", fingerprint: "old", html: "<div>figure</div>" }] },
  }),
  "a file with cells included twice": {
    main: "paper.qmd",
    texts: { "paper.qmd": "{{< include _a.qmd >}}\n\n{{< include _a.qmd >}}\n", "_a.qmd": "```{r}\n1\n```\n" },
    quartoResults: { cells: [1, 2].map(() => ({ path: "_a.qmd", fingerprint: "old", html: "<div>1</div>" })) },
  },
};

for (const [name, saved] of Object.entries(unplaceable)) {
  test(`Visual draws ${name} without results and Preview does not`, async () => {
    const before = posts();
    assert.equal(await q2Draft("p", saved, { preview: true, sanitize: html => html }), null);
    assert.equal(posts(), before);

    const visual = q2Page("p", saved);
    await posted(before + 1);
    assert.deepEqual(Object.keys(workers.at(-1).posts.at(-1).args.tree.texts), Object.keys(saved.texts));
    workers.at(-1).answer("<p>plain</p>");
    assert.equal((await visual).html, "<p>plain</p>");

    // The plain page is held as a draft without results, not as one with them.
    assert.equal(await q2Draft("p", saved), null);
    assert.equal((await q2Page("p", saved)).html, "<p>plain</p>");
    assert.equal((await q2Page("p", { ...saved, quartoResults: null })).html, "<p>plain</p>");
    assert.equal(posts(), before + 1);
    drop();
  });
}

test("a preview does not wait for a module that is still loading", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = posts();
  let first;
  const waits = [];
  q2PreviewDraft("p", tree("loading\n"), {}, null, ready => waits.push(ready)).then(value => { first = value; });
  await posted(before + 1);
  t.mock.timers.tick(Q2_WAIT_MS);
  await until(() => first === null);
  // Later renders neither wait nor queue behind the download.
  assert.equal(await q2PreviewDraft("p", tree("typed\n"), {}, null, ready => waits.push(ready)), null);
  assert.equal(posts(), before + 1);

  const worker = workers.at(-1);
  assert.equal(worker.terminated, false);
  worker.send({ ready: true });
  worker.answer();
  assert.deepEqual(await Promise.all(waits), [true, true]);
  await until(() => rendererReady("https://app.invalid/q2-preview-worker.js"));
  await new Promise(setImmediate);

  // Once loaded, a slow render is waited for.
  let second;
  q2PreviewDraft("p", tree("next\n")).then(value => { second = value; });
  await posted(before + 2);
  t.mock.timers.tick(Q2_WAIT_MS * 2);
  await new Promise(setImmediate);
  assert.equal(second, undefined);
  worker.answer("<p>next</p>");
  await until(() => second === "<p>next</p>");
  drop();
});

test("a module that loads within the wait is rendered by Q2", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = posts();
  let page;
  q2PreviewDraft("p", tree("quick load\n")).then(value => { page = value; });
  await posted(before + 1);
  workers.at(-1).send({ ready: true });
  t.mock.timers.tick(Q2_WAIT_MS);
  await new Promise(setImmediate);
  assert.equal(page, undefined);
  workers.at(-1).answer("<p>quick</p>");
  await until(() => page === "<p>quick</p>");
  drop();
});

test("an aborted preview leaves the compile it shares running", async () => {
  const before = posts();
  const controller = new AbortController();
  const aborted = q2PreviewDraft("p", tree("shared\n"), {}, controller.signal);
  // The preview's own draft is with the worker before another joins it. If the
  // other got there first, this one could outlive the test as the draft being
  // loaded, and the next preview would not start.
  await posted(before + 1);
  const other = q2Draft("p", tree("shared\n"));
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  assert.equal(workers.at(-1).terminated, false);
  workers.at(-1).answer("<p>shared</p>");
  assert.equal(await other, "<p>shared</p>");
  assert.equal(posts(), before + 1);
  drop();
});

test("a silent worker is ended and replaced, and a reporting one is kept", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = () => rendererRequest("https://app.invalid/stall", "render", {}, () => new Worker(), { stallMs: 100 });
  const count = workers.length;
  const first = request();
  const worker = workers.at(-1);
  t.mock.timers.tick(99);
  worker.send({ progress: true });
  t.mock.timers.tick(99);
  assert.equal(worker.terminated, false);
  // More work asked of a silent worker does not keep it alive.
  const second = request();
  const rejected = Promise.all([first, second].map(job => assert.rejects(job, /timed out/)));
  t.mock.timers.tick(1);
  assert.equal(worker.terminated, true);
  await rejected;

  const third = request();
  assert.equal(workers.length, count + 2);
  workers.at(-1).answer();
  await third;
  t.mock.timers.tick(1000);
  assert.equal(workers.at(-1).terminated, false);
});

test("a request without a limit is left running", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const job = rendererRequest("https://app.invalid/other", "render", {}, () => new Worker());
  t.mock.timers.tick(10 ** 8);
  assert.equal(workers.at(-1).terminated, false);
  workers.at(-1).answer("<p>late</p>");
  assert.equal((await job).html, "<p>late</p>");
});

test("a module that fails to load is not waited for again by a redraw", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = posts();
  let wait, page;
  q2PreviewDraft("p", tree("no module\n"), {}, null, ready => { wait = ready; }).then(value => { page = value; });
  await posted(before + 1);
  t.mock.timers.tick(Q2_WAIT_MS);
  await until(() => page === null);
  const worker = workers.at(-1);
  worker.send({ id: worker.posts.at(-1).id, error: "Q2 module could not be fetched (404)" });
  assert.equal(await wait, false);
  drop();
});

test("Preview leaves a file Q2 stopped on until it changes substantially", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = posts();
  const source = "stall\n";
  const stopped = assert.rejects(q2PreviewDraft("stalled", tree(source)), /timed out/);
  await posted(before + 1);
  workers.at(-1).send({ ready: true });
  t.mock.timers.tick(120_000);
  await stopped;

  let waited = false;
  assert.equal(await q2PreviewDraft("stalled", tree(source + "more"), {}, null, () => { waited = true; }), null);
  assert.equal(await q2Draft("stalled", tree(source), { background: true }), null);
  assert.equal(waited, false);
  assert.equal(posts(), before + 1);

  const changed = q2PreviewDraft("stalled", tree(source + "x".repeat(200)));
  await posted(before + 2);
  workers.at(-1).answer("<p>again</p>");
  assert.equal(await changed, "<p>again</p>");
  drop();
});

test("the Q2 worker reports a download that is still moving", async () => {
  const bytes = new TextEncoder().encode("module");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const said = [];
  globalThis.self = { location: globalThis.location, postMessage: message => said.push(message) };
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 3));
      controller.enqueue(bytes.slice(3));
      controller.close();
    },
  }));
  try {
    await import("../../tools/q2/q2-preview-worker.js");
    globalThis.self.onmessage({ data: { id: 1, args: {
      wasm: `/quarto/${digest}/q2.wasm`,
      tree: { main: "p.qmd", full: true, texts: {}, assets: {}, removed: { texts: [], assets: [] } },
    } } });
    await until(() => said.some(message => message.id === 1));
    assert.deepEqual(said.slice(0, -1), [{ progress: true }, { progress: true }, { ready: true }]);
    assert.equal(said.at(-1).result.html, "<p>page</p>");
  } finally {
    globalThis.fetch = fetch;
    delete globalThis.self;
  }
});
