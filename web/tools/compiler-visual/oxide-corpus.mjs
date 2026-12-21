// TEX=/path/to/project/main.tex node tools/compiler-visual/oxide-corpus.mjs [binary]
// The entry's directory is the project. Only a throwaway local copy is edited.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../../tests/helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment, until } from "../../tests/helpers/deployment.mjs";
import { latexNodes } from "../../src/lib/compiler-visual/latex-nodes.js";

const root = resolve(import.meta.dirname, "../../..");
const entry = resolve(process.env.TEX || ".");
const main = basename(entry);
let mirror, deployment, browser, stage = "setup";
const diagnostics = { pageErrors: 0 };

async function publish() {
  const body = new FormData();
  body.set("title", "Local corpus trial");
  body.append("file", new Blob([await readFile(entry)]), main);
  async function add(dir, prefix = "") {
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (file.name.startsWith(".") || file.name === "logs") continue;
      const path = join(dir, file.name), name = prefix + file.name;
      if (name === main || name === "00README.XXX") continue;
      if (file.isDirectory()) await add(path, name + "/");
      else if (file.isFile()) body.append("file", new Blob([await readFile(path)]), name);
    }
  }
  await add(dirname(entry));
  const response = await fetch(deployment.base + "/api/documents", { method: "POST", body,
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" } });
  if (response.status !== 201) throw Error();
  return (await response.json()).slug;
}

// Derive the byte offset from the worker. Unique spelling only disambiguates
// which already-validated surface text node to select.
function candidates(rows, texts) {
  const bytes = Buffer.from(texts[main]);
  const counts = new Map();
  for (const [word] of texts[main].matchAll(/[a-zA-Z]{7,}/g)) counts.set(word, (counts.get(word) || 0) + 1);
  const targets = [];
  for (const node of latexNodes(rows, [main], texts, "/work")) {
    for (const run of node.runs) {
      if (!run.source || !["literal", "argument"].includes(run.origin)) continue;
      const [from, to] = run.source.range;
      const phrase = bytes.subarray(from, to).toString();
      for (const match of phrase.matchAll(/[a-zA-Z]{7,}/g)) {
        const word = match[0];
        if (counts.get(word) !== 1) continue;
        if (match.index === 0 && /[a-zA-Z]/.test(String.fromCharCode(bytes[from - 1]))) continue;
        if (match.index + word.length === phrase.length && /[a-zA-Z]/.test(String.fromCharCode(bytes[to]))) continue;
        targets.push({ word, at: from + Buffer.byteLength(phrase.slice(0, match.index)) + 3 });
      }
    }
  }
  return targets;
}

async function exercise(page, slug) {
  const before = await deployment.snapshot(slug);
  diagnostics.textFiles = Object.keys(before.texts).length;
  diagnostics.entryPresent = Object.hasOwn(before.texts, main);
  page.on("pageerror", () => diagnostics.pageErrors++);
  await page.addInitScript(() => {
    window.oxideStats = { workers: 0, workerErrors: 0, replies: [] };
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        const stats = window.oxideStats;
        stats.workers++;
        this.addEventListener("error", () => stats.workerErrors++);
        this.addEventListener("message", ({ data }) => {
          if (data?.cmd === "workererror") stats.workerErrors++;
          if (data?.cmd !== "compile") return;
          const provenance = typeof data.provenance === "string" ? data.provenance : "";
          if (provenance) window.oxideRows = provenance;
          const log = String(data.log ?? "").replace(/\x1b\[[0-9;]*m/g, "");
          const errors = log.match(/^(?:Error:|Fatal:|! |(?:LaTeX|Package \S+|Class \S+) Error:)/gm);
          stats.replies.push({
            status: Number.isInteger(data.status) ? data.status : null,
            html: Boolean(data.html),
            provenanceBytes: new TextEncoder().encode(provenance).length,
            errors: errors?.length ?? data.diagnostics?.filter(item => item.severity === "error").length ?? 0,
          });
        });
      }
    };
  });
  stage = "open";
  const opened = performance.now();
  await page.goto(deployment.browserBase + "/docs/" + slug);
  const split = page.locator('.layout-picker button[data-layout="split"]');
  if (await split.getAttribute("aria-pressed") !== "true") await split.click();
  const visual = page.locator('.editor-mode-picker button[data-mode="visual"]');
  await visual.waitFor({ timeout: 60000 });
  const menu = page.locator('[data-menubar="view"]');
  const html = page.locator('[data-part="item"][data-value="format-html"]');
  await menu.click();
  if (!await html.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await page.keyboard.press("Escape");
    await menu.click();
  }
  await html.click();
  await page.keyboard.press("Escape");
  stage = "visual";
  if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
  const paper = page.locator(".compiler-visual[contenteditable=true]:visible");
  try {
    await paper.locator("[data-editable]").first().waitFor({ timeout: 60000 });
  } finally {
    Object.assign(diagnostics, await page.evaluate(() => ({
      ...window.oxideStats,
      surfaces: document.querySelectorAll(".compiler-visual").length,
      editable: document.querySelectorAll(".compiler-visual [data-editable]").length,
      locked: document.querySelectorAll(".compiler-visual [data-locked]").length,
    })));
  }
  const openToVisualMs = performance.now() - opened;
  stage = "target";
  const rows = await page.evaluate(() => JSON.parse(window.oxideRows));
  const at = await paper.evaluate((element, targets) => {
    const offsets = new Map(targets.map(({ word, at }) => [word, at]));
    element.focus();
    for (const span of element.querySelectorAll("[data-editable]")) {
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        for (const match of node.data.matchAll(/[a-zA-Z]{7,}/g)) {
          if (!offsets.has(match[0])) continue;
          window.getSelection().collapse(node, match.index + 3);
          return offsets.get(match[0]);
        }
      }
    }
  }, candidates(rows, before.texts));
  if (!Number.isInteger(at)) throw Error();
  const source = Buffer.from(before.texts[main]);
  const expected = Buffer.concat([source.subarray(0, at), Buffer.from("x"), source.subarray(at)]);
  stage = "insert";
  const start = performance.now();
  await page.keyboard.insertText("x");
  const inputMs = performance.now() - start;
  stage = "save";
  const saved = await until("saved change", async () => {
    const next = await deployment.snapshot(slug);
    return Object.keys(before.texts).some(path => before.texts[path] !== next.texts[path]) && next;
  });
  const inputToSaveMs = performance.now() - start;
  stage = "compare";
  if (!Buffer.from(saved.texts[main]).equals(expected) ||
      Object.keys(before.texts).length !== Object.keys(saved.texts).length ||
      Object.keys(before.texts).some(path => path !== main && before.texts[path] !== saved.texts[path]) ||
      Object.keys(before.files).length !== Object.keys(saved.files).length ||
      Object.keys(before.files).some(path => path !== main && before.files[path].digest !== saved.files[path]?.digest)) throw Error();
  console.log(JSON.stringify({ files: Object.keys(before.files).length, entryBytes: source.length,
    openToVisualMs, inputMs, inputToSaveMs, wrongWrites: 0, diagnostics }));
}

try {
  if (!/\.tex$/i.test(main)) throw Error();
  mirror = await ephemeralMirror(process.env.MIRROR || join(root, "../wasm-latex/mirror"));
  deployment = await startDeployment({ label: "oxide_corpus", binary: process.argv[2] || deploymentBinary(),
    advanced: "[assets]\nmirror = " + JSON.stringify(mirror.url) + "\n" });
  if (!deployment?.browserBase) throw Error();
  stage = "upload";
  const slug = await publish();
  stage = "browser";
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim() });
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, ignoreHTTPSErrors: true, serviceWorkers: "block" });
  await context.addCookies([{ name: "librepaper_session", value: deployment.cookie.split("=").slice(1).join("="), url: deployment.browserBase }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = join(root, "web/wasm", basename(url.pathname));
    if (file.endsWith(".wasm") && existsSync(file)) return route.fulfill({ path: file,
      contentType: "application/wasm", headers: { "access-control-allow-origin": "*" } });
    return /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/.test(url.hostname) ? route.continue() : route.abort();
  });
  await exercise(await context.newPage(), slug);
} catch {
  console.error(JSON.stringify({ failed: stage, diagnostics }));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await deployment?.stop?.();
  if (mirror) {
    await new Promise(done => mirror.server.close(done));
    await rm(mirror.tls, { recursive: true, force: true });
  }
}
