import assert from "node:assert/strict";
import test from "node:test";
import { loadRunes } from "../helpers/runes.mjs";
import { readAgentRun, writeAgentRun } from "../../src/lib/build-preferences.js";
import { m } from "../../src/lib/paraglide/messages.js";

const { createRunController } = await loadRunes(new URL("../../src/lib/reader/run-controller.svelte.js", import.meta.url));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for the run");
    await sleep(5);
  }
}

// Replaces the globals the controller reads at call time: localStorage for the
// opt-ins, window for the desktop app, and fetch for both the desktop routes
// and the shared results. Everything is put back when the test ends.
function installEnvironment(t, network) {
  const previousFetch = globalThis.fetch;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => (data.has(key) ? data.get(key) : null),
      setItem: (key, value) => { data.set(key, String(value)); },
      removeItem: (key) => { data.delete(key); },
    },
  });
  globalThis.window = {
    __LIBREPAPER_DESKTOP__: { base: "http://app.test/", version: "3.3.0", protocol: { oldest: 1, current: "99.0.0" } },
  };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://librepaper.test");
    if (url.pathname === "/librepaper/local/run-directory") {
      return json({ project: "paper", path: network.directory, exists: network.directory !== null, suggested: "/home/ann/Quarto" });
    }
    if (url.pathname === "/librepaper/local/run-directory/choose") {
      network.directory = "/run/dir";
      return json({ project: "paper", path: "/run/dir", exists: true, suggested: "/home/ann/Quarto" });
    }
    if (url.pathname === "/api/documents/paper/results") {
      if (init.method === "PUT") {
        network.puts.push(JSON.parse(init.body));
        return json({ bytes: 10, updatedAt: "2026-12-25T10:00:00Z" });
      }
      return network.collab ? json(network.collab) : json({ error: "none" }, 404);
    }
    return json({ error: "unexpected" }, 404);
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete globalThis.localStorage;
  });
}

const okRender = () => ({ ok: false, log: "" });
const pdfRender = () => ({ ok: true, pdf: new Uint8Array([1, 2, 3, 4]), html: undefined, diagnostics: [], log: "" });
// Holds the run until the controller stops it, as a long Quarto run does.
const hangs = (options) => new Promise((_, reject) => {
  options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
});

function sharedRecord(updatedAt, uploaderName = "Ann", extra = {}) {
  return { version: 1, path: "paper.qmd", cells: [], uploaderName, updatedAt, files: [], ...extra };
}

function scene(t, { render = okRender, heading = async () => "" } = {}) {
  const network = { directory: null, collab: null, puts: [] };
  installEnvironment(t, network);
  const env = {
    disposed: false, mayEdit: true, suggestOnly: false, editing: false,
    buildsHere: true, desktop: true, session: null, userId: "ann",
  };
  const world = { tree: { main: "paper.qmd", texts: { "paper.qmd": "# Title\n" }, digests: {} } };
  const preview = {
    restarts: 0,
    format: "quarto",
    path: "paper.qmd",
    runsExplicitly: true,
    localOffered: true,
    navigation: 0,
    generation: 1,
    runOutputRequested: false,
    runOutput: "html",
    typstOutput: "html",
    buildPreferences: { output: "html", backend: "local" },
    tree: () => world.tree,
    scope: () => "scope",
    restart() { this.restarts++; },
    runPage: {
      record(path, sourceGeneration, rendered, options = {}) {
        return { path, sourceGeneration, page: { kind: options.pdf ? "pdf" : "html" } };
      },
      showFresh: () => true,
    },
  };
  const renders = [];
  const cancels = [];
  const renderers = {
    render: (tree, headingValue, options) => {
      renders.push({ tree, heading: headingValue, options });
      return render(options);
    },
    cancelPreview: (options) => { cancels.push(options); },
    snapshotDigest: async () => "digest",
  };
  const desktopClient = {
    present: [],
    asked: [],
    async runDirectoryHas(project, paths) {
      desktopClient.asked.push([...paths]);
      return [...desktopClient.present];
    },
  };
  const notices = [];
  const controller = createRunController({
    slug: "paper",
    access: () => env,
    preview: () => preview,
    headers: () => ({}),
    gather: async () => ({ held: { assets: {} }, missing: [] }),
    heading,
    agentsHere: () => env.buildsHere,
    revision: () => 0,
    usesShared: () => false,
    notice: (kind) => notices.push(kind),
    desktopClient,
    renderers,
  });
  return { controller, preview, env, world, network, renders, cancels, desktopClient, notices, renderers };
}

test("the opt-in is read again when the run is about to execute", async (t) => {
  const s = scene(t, { heading: async () => { writeAgentRun("scope", "paper", false); return ""; } });
  writeAgentRun("scope", "paper", true);
  await s.controller.dir.choose();
  const result = await s.controller.run({ agentPath: "paper.qmd" });
  assert.equal(result.ok, false);
  assert.equal(s.renders.length, 0, "a withdrawn opt-in must not reach the renderer");
  assert.equal(readAgentRun("scope", "paper"), false);
});

test("an opt-in that stays on lets the agent run reach the renderer", async (t) => {
  const s = scene(t);
  writeAgentRun("scope", "paper", true);
  await s.controller.dir.choose();
  await s.controller.run({ agentPath: "paper.qmd" });
  assert.equal(s.renders.length, 1);
});

test("a Run with no folder waits for one; dismissing the dialog drops it and closing it keeps it", async (t) => {
  const kept = scene(t);
  const first = await kept.controller.run({ refreshCache: true });
  assert.equal(first.reason, "no_run_directory");
  assert.equal(kept.controller.dirPageOpen, true);
  kept.controller.closeDirPage();
  assert.equal(kept.controller.dirPageOpen, false);
  await kept.controller.dir.choose();
  await waitFor(() => kept.renders.length === 1);
  assert.equal(kept.renders[0].options.refreshCache, true, "the waiting Run keeps its options");
});

test("dismissing the folder dialog drops a Run that was waiting for a folder", async (t) => {
  const s = scene(t);
  await s.controller.run({});
  s.controller.dismissDirPage();
  assert.equal(s.controller.dirPageOpen, false);
  await s.controller.dir.choose();
  await sleep(20);
  assert.equal(s.renders.length, 0, "a dismissed Run does not start once a folder is chosen");
});

test("refreshResults does not cut a run in progress short", async (t) => {
  const s = scene(t, { render: hangs });
  await s.controller.dir.choose();
  const pending = s.controller.run({});
  await waitFor(() => s.renders.length === 1);
  s.network.collab = sharedRecord("2026-12-01T00:00:00Z");
  await s.controller.refreshResults();
  assert.equal(s.preview.restarts, 0);
  s.controller.stop();
  await pending;
});

test("refreshResults does not redraw over this person's own run", async (t) => {
  const s = scene(t, { render: pdfRender });
  await s.controller.dir.choose();
  s.network.collab = sharedRecord("2026-12-01T00:00:00Z");
  const result = await s.controller.run({ output: "pdf" });
  assert.equal(result.ok, true);
  await waitFor(() => s.network.puts.length === 1);
  assert.equal(s.controller.results.own, true);
  s.preview.restarts = 0;
  await s.controller.refreshResults();
  assert.equal(s.preview.restarts, 0);
});

test("refreshResults redraws only when the visible record changed", async (t) => {
  const s = scene(t);
  s.network.collab = sharedRecord("2026-12-01T00:00:00Z");
  await s.controller.refreshResults();
  assert.equal(s.preview.restarts, 1);
  await s.controller.refreshResults();
  assert.equal(s.preview.restarts, 1, "the same record does not redraw");
  s.network.collab = sharedRecord("2026-12-02T00:00:00Z");
  await s.controller.refreshResults();
  assert.equal(s.preview.restarts, 2);
});

test("a shared record is checked against sharing and access again at upload time", async (t) => {
  const s = scene(t, { render: pdfRender });
  let reads = 0;
  // The first read is shareRunResults' own check; the second is the upload's.
  Object.defineProperty(s.env, "mayEdit", { configurable: true, get() { reads += 1; return reads === 1; } });
  await s.controller.dir.choose();
  await s.controller.run({ output: "pdf" });
  await sleep(20);
  assert.equal(reads >= 2, true);
  assert.equal(s.network.puts.length, 0, "access withdrawn before the upload stops it");
});

test("a shared record uploads when sharing and access allow it", async (t) => {
  const s = scene(t, { render: pdfRender });
  await s.controller.dir.choose();
  await s.controller.run({ output: "pdf" });
  await waitFor(() => s.network.puts.length === 1);
});

test("turning sharing off stops a run from uploading", async (t) => {
  const s = scene(t, { render: pdfRender });
  s.controller.setSharing(false);
  await s.controller.dir.choose();
  await s.controller.run({ output: "pdf" });
  await sleep(20);
  assert.equal(s.network.puts.length, 0);
});

test("filesFor returns the figures of the last run only for its own file", async (t) => {
  const s = scene(t);
  s.network.collab = sharedRecord("2026-12-01T00:00:00Z", "Ann", { files: [{ path: "fig.png" }] });
  await s.controller.refreshResults();
  assert.deepEqual(s.controller.filesFor("paper.qmd"), [{ path: "fig.png" }]);
  assert.equal(s.controller.filesFor("other.qmd"), null);
});

test("directoryHas follows the answer, redraws once per change, and is dropped without a usable folder", async (t) => {
  const s = scene(t);
  await s.controller.dir.choose();
  s.world.tree = { main: "paper.qmd", texts: { "paper.qmd": "![Plot](plot.png)\n" }, digests: {} };
  s.desktopClient.present = ["plot.png"];
  s.controller.askDirectory();
  await sleep(600);
  assert.deepEqual([...s.controller.directoryHas], ["plot.png"]);
  assert.equal(s.preview.restarts, 1);

  s.controller.askDirectory();
  await sleep(600);
  assert.equal(s.desktopClient.asked.length, 1, "the same question is not asked twice");
  assert.equal(s.preview.restarts, 1);

  s.world.tree = { main: "paper.qmd", texts: { "paper.qmd": "# Title\n" }, digests: {} };
  s.controller.askDirectory();
  await sleep(600);
  assert.equal(s.controller.directoryHas.size, 0);
  assert.equal(s.preview.restarts, 2, "a changed answer redraws once");

  s.world.tree = { main: "paper.qmd", texts: { "paper.qmd": "![Plot](plot.png)\n" }, digests: {} };
  s.desktopClient.present = ["plot.png"];
  s.controller.askDirectory();
  await sleep(600);
  assert.equal(s.controller.directoryHas.size, 1);
  s.controller.dir.reset();
  s.controller.askDirectory();
  assert.equal(s.controller.directoryHas, null, "no usable folder drops the answer");
  await sleep(600);
  assert.equal(s.controller.directoryHas, null);
  assert.equal(s.desktopClient.asked.length, 2, "no usable folder asks nothing more");
});

test("stop cancels a run in progress", async (t) => {
  const s = scene(t, { render: hangs });
  await s.controller.dir.choose();
  const pending = s.controller.run({});
  await waitFor(() => s.renders.length === 1);
  s.controller.stop();
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(s.renders[0].options.signal.aborted, true);
  assert.deepEqual(s.cancels.at(-1), { keepWarm: true });
  assert.equal(s.controller.running, false);
  assert.equal(s.controller.state.phase, "idle");
});

test("diagnostics name a collaborator's Typst results", async (t) => {
  const s = scene(t);
  s.preview.format = "typst";
  s.preview.path = "main.typ";
  s.network.collab = { version: 1, engine: "calepin", path: "main.typ", files: [{ path: "fig.png" }], uploaderName: "Ann", updatedAt: "2026-12-01T00:00:00Z" };
  await s.controller.refreshResults();
  assert.equal(s.controller.results.calepin, true);
  assert.equal(s.controller.results.own, false);
  const note = s.controller.results.note;
  assert.ok(s.controller.diagnostics.some((item) => item.severity === "info" && item.message === note));
});

test("diagnostics name a failed run", async (t) => {
  const s = scene(t, { render: () => { throw new Error("boom"); } });
  await s.controller.dir.choose();
  const result = await s.controller.run({});
  assert.equal(result.reason, "failed");
  assert.equal(s.controller.entry.phase, "failed");
  assert.ok(s.controller.diagnostics.some((item) => item.severity === "error" && item.message === m.readerb_run_failed()));
});

test("a document with code that has not been run says what produces the real output", async (t) => {
  const s = scene(t);
  const hinted = () => s.controller.diagnostics.some((item) => item.severity === "info" && item.message === m.readerb_run_quarto_hint());
  assert.equal(hinted(), false, "nothing to run, nothing to say");
  const other = scene(t);
  other.world.tree = { main: "paper.qmd", texts: { "paper.qmd": "```{r}\n1 + 1\n```\n" }, digests: {} };
  assert.ok(other.controller.diagnostics.some((item) => item.message === m.readerb_run_quarto_hint()));
});
