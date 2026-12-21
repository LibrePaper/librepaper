import toolbarRegression from "./toolbar-regression.mjs";
import replaceRegression from "./replace-regression.mjs";
// Run against a compiler-visual build, using the same environment as ../browser.mjs.
// DEEP=1 uses complete tutorial projects. LIST=1 prints the matrix. CASES='typst/|table' filters it. JOBS=3 limits open tabs.
// UX_Q2=1 selects the Quarto cases and requires a patched Q2 Visual build.
// RECORD=path.json FORMAT=markdown BODY=fixture.md records a headed session. REPLAY=1 uses bundled recordings.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../../../tests/helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment } from "../../../tests/helpers/deployment.mjs";
import prose from "./prose.mjs";
import marks from "./marks.mjs";
import typstMarks from "./typst-marks.mjs";
import blocks from "./blocks.mjs";
import tables from "./tables.mjs";
import objects from "./objects.mjs";
import moves from "./moves.mjs";
import parity from "./parity.mjs";
import structures from "./structures.mjs";
import liveWorkflows from "./live-workflows.mjs";
import clipboardWorkflows from "./clipboard-workflows.mjs";
import matrixProse from "./matrix-prose.mjs";
import matrixObjects from "./matrix-objects.mjs";
import matrixExtra from "./matrix-extra.mjs";
import orgWorkflows from "./org-workflows.mjs";
import insertWorkflows from "./insert-workflows.mjs";
import reviewWorkflows from "./review-workflows.mjs";
import { record } from "./record.mjs";
import { replay, validateId, validateRecording } from "./replay.mjs";

const root = resolve(import.meta.dirname, "../../../..");
const extensions = { markdown: "md", quarto: "qmd", typst: "typ", latex: "tex", html: "html", org: "org" };
const q2Run = process.env.UX_Q2 === "1";
const recordPath = process.env.RECORD;
const replayPath = process.env.REPLAY;
if (recordPath && replayPath) throw Error("Choose either RECORD or REPLAY");
const filter = new RegExp(process.env.CASES || ".");
const deep = !recordPath && !replayPath && process.env.DEEP === "1";
const capture = recordPath ? await captureInput() : null;
const recordings = capture || deep ? [] : await loadRecordings(replayPath);
const matrix = capture ? [["recordings", [capture]]] :
  replayPath ? [["recordings", recordings]] : deep ? await Promise.all(
  ["figures", "refs", "equations", "rich", "polish", "md-objects", "tex-objects", "science-workflows", "matrix-science"].map(async group => [group, (await import("./" + group + ".mjs")).default]),
) : Object.entries({ prose, marks: [...marks, ...typstMarks], blocks, tables, objects, moves, parity, structures, liveWorkflows, clipboardWorkflows, matrixProse, matrixObjects, matrixExtra, orgWorkflows, insertWorkflows, reviewWorkflows, toolbarRegression, replaceRegression, recordings });
const tests = matrix.flatMap(([group, rows]) =>
  rows.map(row => ({ group, ...row }))).filter(({ format, id }) =>
    (!q2Run || format === "quarto") &&
    (capture || replayPath || filter.test(format + "/" + id) || filter.test(id)));
if (!tests.length) throw Error("No matching cases");
if (process.env.LIST === "1") {
  for (const { group, id, format, unsupported } of tests) console.log(JSON.stringify({ group, id, format, unsupported }));
  process.exit(0);
}
for (const { group, id, format, unsupported } of tests) {
  if (unsupported !== undefined) console.log(JSON.stringify({ group, id, format, status: "unsupported", unsupported }));
}
const runnable = tests.filter(test => test.unsupported === undefined);
if (!runnable.length) process.exit(0);
const jobs = Number(process.env.JOBS || 3);
if (!Number.isInteger(jobs) || jobs < 1) throw Error("JOBS must be a positive integer");
let mirror, deployment, browser;

async function captureInput() {
  const { FORMAT: format, BODY: bodyPath } = process.env;
  if (!recordPath.endsWith(".json") || !Object.hasOwn(extensions, format) || !bodyPath)
    throw Error("Recording requires RECORD=/path/name.json FORMAT=<format> BODY=/path/to/fixture");
  if (existsSync(recordPath)) throw Error("Recording path already exists: " + recordPath);
  const id = basename(recordPath, ".json");
  validateId(id);
  return { version: 1, id, format, body: await readFile(bodyPath, "utf8") };
}

async function loadRecordings(path) {
  const bundled = !path || path === "1";
  const directory = bundled ? join(import.meta.dirname, "recordings") : path;
  let files;
  if (!bundled && !(await stat(path)).isDirectory()) files = [path];
  else {
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (bundled && error.code === "ENOENT") return [];
      throw error;
    });
    files = entries.filter(entry => entry.isFile() && entry.name.endsWith(".json"))
      .map(entry => join(directory, entry.name)).sort();
  }
  return Promise.all(files.map(async file => {
    const recording = validateRecording(JSON.parse(await readFile(file, "utf8")));
    return { ...recording, run: env => replay(env, recording.steps) };
  }));
}

function wrapper(format) {
  const start = "Start sentinel.\n\n";
  const end = "\n\nEnd sentinel.\n";
  if (format === "html") return ["<!doctype html><html><body><p>Start sentinel.</p>", "<p>End sentinel.</p></body></html>\n"];
  if (format === "latex") return ["\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n" + start, end + "\\end{document}\n"];
  if (format === "quarto") return ["---\ntitle: Trial\nformat: html\n---\n\n" + start, end];
  return [start, end];
}

function wrap(format, body) {
  const [start, end] = wrapper(format);
  return start + body + end;
}

async function captureRecording(context) {
  const { format, body } = capture;
  const { slug } = await publish(format, wrap(format, body), null, []);
  const page = await context.newPage();
  try {
    const env = await open(page, slug, format);
    const steps = await record(env);
    // Allow the last edit to reach persistence, then wait for saved source to stabilize.
    const read = async () => Object.values((await deployment.snapshot(slug, AbortSignal.timeout(5000))).texts)[0];
    await env.wait(1000);
    let actual = await read();
    const deadline = Date.now() + 3800;
    while (true) {
      await env.wait(600);
      const next = await read();
      if (next === actual) break;
      if (Date.now() >= deadline) throw Error("Saved source did not settle");
      actual = next;
    }
    const [start, end] = wrapper(format);
    if (typeof actual !== "string" || actual.length < start.length + end.length ||
      !actual.startsWith(start) || !actual.endsWith(end))
      throw Error("Saved source changed the fixture wrapper");
    const expected = actual.slice(start.length, actual.length - end.length);
    const recording = validateRecording({ ...capture, expected, steps });
    // Keep the headed window alive until the fresh tab finishes replaying.
    const verified = await exercise(context, { ...recording, group: "recordings", run: env => replay(env, steps) });
    if (!verified) throw Error("Fresh replay did not reproduce the recording");
    await writeFile(recordPath, JSON.stringify(recording, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.error("Wrote " + recordPath);
  } finally {
    await page.close();
  }
}

async function addSupportFiles(body, dir, main, paths, overrides, prefix = "") {
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, file.name);
    const name = prefix + file.name;
    if (name === main) continue;
    if (file.isDirectory()) await addSupportFiles(body, path, main, paths, overrides, name + "/");
    else if (file.isFile()) {
      body.append("file", new Blob([overrides[name] ?? await readFile(path)]), name);
      paths.push(name);
    }
  }
}

async function publish(format, source, main, supportPaths, overrides) {
  const title = "UX " + format;
  if (!deep && format !== "latex") return deployment.publish({ title, source_format: format, source });
  const body = new FormData();
  body.append("title", title);
  body.append("file", new Blob([source]), main || "main.tex");
  if (deep) await addSupportFiles(body, join(root, "docs/examples/tutorial-" + format), main, supportPaths, overrides);
  const response = await fetch(deployment.base + "/api/documents", { method: "POST", body,
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" } });
  if (response.status !== 201) throw Error(format + " upload failed " + response.status + ": " + await response.text());
  return response.json();
}

async function open(page, slug, format) {
  await page.goto(deployment.browserBase + "/docs/" + slug, { waitUntil: "domcontentloaded", timeout: 20000 });
  const split = page.locator('.layout-picker button[data-layout="split"]');
  await split.waitFor({ timeout: 15000 });
  if (await split.getAttribute("aria-pressed") !== "true") await split.click();
  const visual = page.locator('.editor-mode-picker button[data-mode="visual"]');
  await visual.waitFor({ timeout: 15000 });
  if (format === "typst" || format === "latex") {
    const menu = page.locator('[data-menubar="view"]');
    const html = page.locator('[data-part="item"][data-value="format-html"]');
    await menu.click();
    if (!await html.waitFor({ timeout: 1600 }).then(() => true, () => false)) {
      await page.keyboard.press("Escape");
      await menu.click();
    }
    await html.click();
    await page.keyboard.press("Escape");
  }
  if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
  const q2 = format === "quarto";
  const compilerPaper = ".compiler-visual[contenteditable=true]:visible";
  const paper = page.locator(compilerPaper);
  const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
  const ready = paper.filter({ hasText: deep ? "Welcome to LibrePaper" : "End sentinel." });
  if (q2) {
    const legacy = page.locator(".pm-paper .ProseMirror:not(.compiler-visual):visible");
    await ready.or(legacy).first().waitFor({ timeout: 20000 });
    if (!await ready.isVisible()) throw Error("Quarto opened the legacy Visual editor instead of Q2 Visual");
  } else await ready.waitFor({ timeout: 20000 });
  const toolbar = page.locator(".pm-app-toolbar .band-items:visible");
  return {
    page, paper, preview, visual, format, q2,
    key: key => page.keyboard.press(key),
    type: text => page.keyboard.type(text),
    wait: ms => page.waitForTimeout(ms),
    button: label => toolbar.getByRole("button", { name: label, exact: true }).click(),
    async heading(style) {
      await toolbar.locator(".pm-heading-control").click();
      await page.locator('.explorer-menu [data-block-style="' + style + '"]:visible').click();
    },
    async select(text, start = 0, end = text.length, occurrence = 0) {
      // Compiler surfaces retain contenteditable while a new projection is pending.
      const editable = paper.and(page.locator(':not([aria-readonly="true"])'));
      await editable.evaluate((editor, { text, start, end, occurrence }) => {
        editor.focus();
        const nodes = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        let all = "";
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          nodes.push({ n, at: all.length });
          all += n.data;
        }
        let base = -text.length;
        for (let i = 0; i <= occurrence; ++i) {
          base = all.indexOf(text, base + text.length);
          if (base < 0) throw Error("Missing visible text " + JSON.stringify(text) + " occurrence " + i);
        }
        function point(offset, right) {
          const pos = base + offset;
          const node = nodes.find(({ n, at }) => at + n.length > pos || !right && at + n.length === pos) ?? nodes.at(-1);
          if (!node || pos < 0 || pos > all.length) throw Error("Invalid selection position " + pos);
          return [node.n, pos - node.at];
        }
        const anchor = point(start, start === end ? start !== text.length : start < end);
        const head = start === end ? anchor : point(end, end < start);
        window.getSelection().setBaseAndExtent(...anchor, ...head);
      }, { text, start, end, occurrence });
      // Allow ProseMirror's selectionchange observer to run before a toolbar click.
      await page.waitForTimeout(35);
    },
  };
}

async function exercise(context, test) {
  const { id, group, format, body, expected = body } = test;
  const source = deep ? body : wrap(format, body);
  const wrapped = !deep && typeof expected === "string" ? wrap(format, expected) : expected;
  const want = test.preamble ? test.preamble(wrapped) : wrapped;
  const main = deep ? "librepaper." + extensions[format] : null;
  const supportPaths = [];
  let originalFiles;
  const matches = actual => typeof want === "function" ? want(actual) :
    want instanceof RegExp ? want.test(actual) : want === actual;
  const row = { id, group, format, status: "fail", phase: "setup", source,
    expected: typeof want === "string" ? want : String(want), errors: [] };
  if (q2Run) row.engine = "q2";
  if (group === "recordings") row.steps = test.steps;
  if (test.adaptation) row.adaptation = test.adaptation;
  const start = Date.now();
  let page, env, slug;
  const peers = [];
  const monitor = tab => {
    tab.setDefaultTimeout(3500);
    tab.on("pageerror", error => {
      if (row.errors.length < 3) row.errors.push(error.message.slice(0, 200));
    });
  };
  const openWithPeer = async tab => ({ ...await open(tab, slug, format), openPeer, openDonor });
  async function newPeer() {
    const peer = await context.newPage();
    peers.push(peer);
    monitor(peer);
    return peer;
  }
  async function openPeer() {
    return openWithPeer(await newPeer());
  }
  async function openDonor(donorFormat, donorBody) {
    const donor = await publish(donorFormat, wrap(donorFormat, donorBody), null, []);
    return open(await newPeer(), donor.slug, donorFormat);
  }
  const snapshot = () => deployment.snapshot(slug, AbortSignal.timeout(5000));
  const read = async () => {
    const project = await snapshot();
    if (!deep) return Object.values(project.texts)[0];
    if (originalFiles) {
      for (const path of supportPaths) {
        if (project.files[path]?.digest !== originalFiles[path].digest)
          throw Error("Support file changed: " + path);
      }
      if (Object.keys(project.files).length !== Object.keys(originalFiles).length)
        throw Error("Project file count changed");
    }
    return project.texts[main];
  };
  try {
    page = await context.newPage();
    monitor(page);
    ({ slug } = await publish(format, source, main, supportPaths, test.supportOverrides ?? {}));
    if (deep) {
      const original = await snapshot();
      if (original.texts[main] !== source) throw Error("Uploaded main source differs");
      for (const path of supportPaths) {
        if (!original.files[path]) throw Error("Missing support file: " + path);
      }
      originalFiles = original.files;
    }
    env = await openWithPeer(page);
    row.setupMs = Date.now() - start;
    row.phase = "action";
    await test.run(env);
    row.actionMs = Date.now() - start - row.setupMs;
    row.phase = "verify";
    // Don't accept a stale initial snapshot for undo, cancel or protected content.
    await env.wait(600);
    const deadline = Date.now() + 3800;
    while (!matches(row.actual = await read())) {
      if (Date.now() >= deadline) throw Error(row.actual === source ? "Source unchanged" : "Unexpected saved source");
      await env.wait(200);
    }
    if (await test.check?.(env) === false) throw Error("Visual check returned false");
    if (!await env.paper.isVisible() || await env.visual.getAttribute("aria-pressed") !== "true")
      throw Error(q2Run ? "Left Q2 Visual mode" : "Left Visual mode");
    if (row.errors.length) throw Error("Page error");
    row.status = "pass";
  } catch (error) {
    row.error = String(error.message || error).slice(0, 450);
  } finally {
    if (env && !page.isClosed()) {
      [row.visual, row.preview, row.caret] = await Promise.all([
        env.paper.innerText({ timeout: 800 }).catch(() => null),
        env.preview.locator("body").innerText({ timeout: 1000 }).catch(() => null),
        env.paper.evaluate(editor => {
          const s = window.getSelection();
          if (!s.rangeCount || !editor.contains(s.focusNode)) return null;
          const r = document.createRange();
          r.selectNodeContents(editor);
          r.setEnd(s.focusNode, s.focusOffset);
          return { offset: r.toString().length, selected: s.toString(), focused: editor === document.activeElement };
        }, null, { timeout: 800 }).catch(() => null),
      ]);
    }
    if (slug && row.status === "fail") row.actual = await read().catch(() => row.actual);
    await Promise.all(peers.map(peer => peer.close().catch(() => {})));
    if (row.status === "pass" && row.errors.length) {
      row.status = "fail";
      row.error = "Page error";
    }
    row.ms = Date.now() - start;
    if (!recordPath) console.log(JSON.stringify(row));
    else if (row.status === "fail") console.error("Fresh replay failed during " + row.phase);
    await page?.close().catch(() => {});
  }
  if (q2Run && row.status === "fail") process.exitCode = 1;
  return row.status === "pass";
}

try {
  if (runnable.some(test => test.format === "latex" || test.donorFormat === "latex"))
    mirror = await ephemeralMirror(process.env.MIRROR || join(root, "../wasm-latex/mirror"));
  browser = await chromium.launch({ headless: !capture,
    executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim() });
  const context = await browser.newContext({ viewport: { width: 2200, height: 950 }, ignoreHTTPSErrors: true, serviceWorkers: "block" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = join(root, "web/wasm", basename(url.pathname));
    if (file.endsWith(".wasm") && existsSync(file)) return route.fulfill({ path: file,
      contentType: "application/wasm", headers: { "access-control-allow-origin": "*" } });
    return /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/.test(url.hostname) ? route.continue() : route.abort();
  });
  // Interleave formats to avoid starting many LaTeX engines at once.
  const groups = [...new Set(runnable.map(t => t.format))].map(f => runnable.filter(t => t.format === f));
  const ordered = Array.from({ length: Math.max(...groups.map(g => g.length)) },
    (_, i) => groups.flatMap(g => g[i] ? [g[i]] : [])).flat();
  // Each scratch deployment has normal upload and request limits.
  for (let i = 0; i < ordered.length; i += 20) {
    deployment = await startDeployment({ label: "visual_ux", binary: process.argv[2] || deploymentBinary(),
      advanced: mirror ? "[assets]\nmirror = " + JSON.stringify(mirror.url) + "\n" : null });
    if (!deployment?.browserBase) throw Error(deployment?.unavailable || "Missing test binary");
    await context.addCookies([{ name: "librepaper_session", value: deployment.cookie.split("=").slice(1).join("="), url: deployment.browserBase }]);
    // Keep keyboard focus during recordings and native clipboard tests.
    const batch = ordered.slice(i, i + 20);
    if (capture) {
      await captureRecording(context);
      break;
    }
    const serial = test => test.group === "moves" || test.group === "recordings" ||
      test.group === "liveWorkflows" || test.id === "equation-cut-paste";
    for (const test of batch.filter(serial)) {
      const passed = await exercise(context, test);
      if (!passed && replayPath) process.exitCode = 1;
    }
    const queue = batch.filter(test => !serial(test)).values();
    await Promise.all(Array.from({ length: jobs }, async () => {
      for (const test of queue) await exercise(context, test);
    }));
    await deployment.stop();
    deployment = null;
  }
} finally {
  await browser?.close();
  await deployment?.stop?.();
  if (mirror) {
    await new Promise(done => mirror.server.close(done));
    await rm(mirror.tls, { recursive: true, force: true });
  }
}
