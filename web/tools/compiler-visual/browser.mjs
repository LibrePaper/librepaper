// Run with Node against a server built with the experimental reader embedded.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../../tests/helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment, until } from "../../tests/helpers/deployment.mjs";

const root = resolve(import.meta.dirname, "../../..");
const oxide = join(import.meta.dirname, "oxide");
const inputs = {
  markdown: "# Trial\n\nHello world.\n",
  typst: "= Trial\n\nHello world.\n",
  html: "<!doctype html><html><body><h1>Trial</h1><p>Hello world.</p></body></html>\n",
  quarto: "---\ntitle: Trial\nformat: html\n---\n\nHello world.\n",
  latex: readFileSync(join(oxide, "demo.tex"), "utf8"),
};
const cases = [
  ...Object.keys(inputs).map(format => ({ name: format, format })),
  { name: "typst-lorem", format: "typst", typed: " #lorem(10) ", lorem: true },
  { name: "html-escape", format: "html", typed: "<&", native: "&lt;&amp;" },
  { name: "latex-heading", format: "latex", word: "methods" },
  { name: "latex-table", format: "latex", word: "coast" },
];
const selected = cases.filter(test =>
  (!process.env.FORMATS || process.env.FORMATS.split(",").includes(test.format)) &&
  (!process.env.CASES || process.env.CASES.split(",").includes(test.name)));
assert.ok(selected.length, "No matching browser cases");
let mirror, deployment, browser, bridge;

async function publish(format, source) {
  if (format !== "latex") return deployment.publish({ title: "Compiler " + format, source_format: format, source });
  // Preserve the operator-approved filename in the trusted LaTeX manifest.
  const body = new FormData();
  body.append("title", "Compiler LaTeX");
  body.append("file", new Blob([source]), "demo.tex");
  const result = await fetch(deployment.base + "/api/documents", { method: "POST", body,
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" } });
  assert.equal(result.status, 201);
  return result.json();
}

async function exercise(page, { name, format, word = "world", typed = "x", native = typed, lorem = false }) {
  const insert = text => word.slice(0, 2) + text + word.slice(2);
  const expected = insert(native);
  const marker = lorem ? "wo " : insert(typed);
  const rendered = lorem ? /wo\s+(?:\S+\s+){10}rld/ : null;
  const source = inputs[format];
  const { slug } = await publish(format, source);
  // Observe actual replies so the stock renderer fallback cannot pass the test.
  await page.addInitScript(({ marker, lorem }) => {
    window.compiledEdits = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener("message", ({ data }) => {
          const html = data?.page?.html ?? data?.result?.html ?? data?.result;
          if (typeof html === "string") {
            const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
            if (lorem ? !/wo\s+(?:\S+\s+){10}rld/.test(text) : !text.includes(marker)) return;
            if (data.page?.map) window.compiledEdits.push("mapped");
            if (/q2/i.test(new URL(url, location.href).pathname)) window.compiledEdits.push("q2");
          }
        });
      }
    };
  }, { marker, lorem });
  let oxideEdit = false;
  page.on("response", async response => {
    if (response.url().endsWith("/compile") && response.request().method() === "POST" && response.ok()) {
      const result = await response.json().catch(() => null);
      if (result?.html?.includes(marker) && result.nodes?.length) oxideEdit = true;
    }
  });
  await page.goto(deployment.browserBase + "/docs/" + slug);
  const split = page.locator('.layout-picker button[data-layout="split"]');
  await split.waitFor();
  if (await split.getAttribute("aria-pressed") !== "true") await split.click();
  const picker = mode => page.locator('.editor-mode-picker button[data-mode="' + mode + '"]');
  await picker("visual").waitFor({ timeout: 60000 });
  if (format === "typst" || format === "latex") {
    const menu = page.locator('[data-menubar="view"]');
    const html = page.locator('[data-part="item"][data-value="format-html"]');
    await menu.click();
    // Reader initialization can dismiss the menu as the file gains focus.
    if (!await html.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
      await page.keyboard.press("Escape");
      await menu.click();
    }
    await html.click();
    await page.keyboard.press("Escape");
  }
  if (await picker("visual").getAttribute("aria-pressed") !== "true") await picker("visual").click();
  // Quarto deliberately exercises the existing Visual path.
  const paper = page.locator(format === "quarto" ? ".pm-paper .ProseMirror:visible" :
    ".compiler-visual[contenteditable=true]:visible");
  await paper.waitFor();
  const target = format === "quarto" ? paper : paper.locator("[data-editable]").filter({ hasText: word }).first();
  await target.waitFor();
  await target.evaluate((element, word) => {
    element.closest("[contenteditable=true]").focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const start = node.data.indexOf(word);
      if (start < 0) continue;
      window.getSelection().collapse(node, start + 2);
      return;
    }
    throw Error("No editable word");
  }, word);
  await page.keyboard.type(typed);
  const edited = source.replace(word, expected);
  await until(format + " exact Visual edit", async () => {
    const snapshot = await deployment.snapshot(slug);
    return Object.values(snapshot.texts).includes(edited);
  });
  const preview = page.locator('iframe[src*="/raw/"]:visible').first();
  await preview.waitFor();
  await until(format + " visible edited Preview", async () => {
    const text = await preview.contentFrame().locator("body").innerText({ timeout: 1500 });
    return rendered ? rendered.test(text) : text.includes(marker);
  });
  if (format === "latex") await until("observer response for edited source", () => oxideEdit);
  else {
    const route = format === "quarto" ? "q2" : "mapped";
    assert.ok(await page.evaluate(key => window.compiledEdits.includes(key), route),
      format + " requires an edited " + route + " worker reply");
  }
  await picker("source").click();
  await page.locator(".cm-content .cm-line").filter({ hasText: expected }).waitFor();
  console.log(name + " persisted exact source, updated HTML Preview and returned to Source mode");
}

try {
  if (selected.some(test => test.format === "latex")) {
    mirror = await ephemeralMirror(process.env.MIRROR || join(root, "../wasm-latex/mirror"));
  }
  deployment = await startDeployment({ label: "compiler_visual", binary: process.argv[2] || deploymentBinary(),
    advanced: mirror ? "[assets]\nmirror = " + JSON.stringify(mirror.url) + "\n" : null });
  if (!deployment?.browserBase) throw Error(deployment?.unavailable || "Missing test binary");
  if (mirror) {
    bridge = spawn("bun", ["server.mjs", "demo.json"], {
      cwd: oxide, stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, PORT: new URL(process.env.LP_OXIDE || "http://127.0.0.1:4195").port,
        LP_OXIDE_ORIGIN: deployment.browserBase },
    });
    await new Promise((ready, fail) => {
      bridge.stdout.once("data", ready);
      bridge.once("error", fail);
      bridge.once("exit", code => fail(Error("LaTeXML bridge exited " + code)));
    });
  }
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
  const failures = [];
  for (const test of selected) {
    const page = await context.newPage();
    page.on("pageerror", error => console.error(test.name, error.message));
    try { await exercise(page, test); }
    catch (error) { console.error(test.name, error.message); failures.push(test.name); }
    finally { await page.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  bridge?.kill();
  await browser?.close();
  await deployment?.stop?.();
  if (mirror) {
    await new Promise(done => mirror.server.close(done));
    await rm(mirror.tls, { recursive: true, force: true });
  }
}
