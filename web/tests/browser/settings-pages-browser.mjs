// Where a setting lives, in the dialog itself. Where a format renders and the
// command that renders it are configured on the Rendering page; the Tools page
// holds the programs on this computer and, only while something runs, its activity; and the Account page carries
// the server.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-settings-pages-"));
const screenshotDir = process.env.SETTINGS_SCREENSHOT_DIR;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const harness = join(temporary, "Harness.svelte");
const clientMock = join(temporary, "client.js");
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

writeFileSync(harness, `
<script>
  import SettingsDialog from ${JSON.stringify(join(root, "web/src/components/settings/SettingsDialog.svelte"))};
  import QuotaSettings from ${JSON.stringify(join(root, "web/src/components/settings/QuotaSettings.svelte"))};
  let open = $state(false);
  let category = $state("rendering");
  window.show = (page) => { category = page; open = true; };
  window.applied = [];
</script>
{#if location.pathname === "/quota"}
  <QuotaSettings />
{:else}
  <SettingsDialog bind:open bind:category userId="user"
                  account={location.pathname === "/plain/account" ? { provider: "github", handle: "user" } : {}}
                  onbuildpreferences={(format, next) => { window.applied.push(next); }}
                  remoteConnected={true} />
{/if}
`);

writeFileSync(clientMock, `
export const INSTALL_URL = "https://librepaper.org/desktop-app.html";
export const DESKTOP_ONLY_MESSAGE = "This needs the LibrePaper desktop app.";
export const desktop = () => window.__LIBREPAPER_DESKTOP__ ?? null;
export const negotiation = () => "ok";
export const mismatchText = () => "";
export const LOCAL_OUTPUTS = { latex: ["pdf"], typst: ["pdf", "html"], markdown: ["html", "pdf", "docx"], quarto: ["html", "pdf", "docx"] };
export const rendererKey = (format, output) => format + "." + output;
export async function setRenderer() { return {}; }
export async function resetRenderer() { return {}; }
export async function capabilities() { return {}; }
export function forgetCapabilities() {}
export async function shellAction() {}
export async function desktopReport() { return "Desktop app test report"; }
export async function manage(path) {
  if (path !== "/state") throw new Error("unexpected management call " + path);
  return {
    version: "1.0.0", jobs: [], sessions: [],
    settings: { renderers: {
      "latex.pdf": { command: ["latexmk", "-pdf", "{input}"], result: "{stem}.pdf", edited: false, found: true, version: "4.85" },
      "typst.pdf": { command: ["typst", "compile", "{input}", "{stem}.pdf"], result: "{stem}.pdf", edited: false, found: true, version: "0.13.0" },
      "quarto.html": { command: ["quarto", "render", "{input}", "--to", "html"], result: "{stem}.html", edited: false, found: true, version: "1.6.0" },
      "quarto.pdf": { command: ["quarto", "render", "{input}", "--to", "pdf"], result: "{stem}.pdf", edited: false, found: true, version: "1.6.0" },
      "quarto.docx": { command: ["quarto", "render", "{input}", "--to", "docx"], result: "{stem}.docx", edited: false, found: true, version: "1.6.0" },
    } },
    tools: {
      zotero: { available: true, version: "7.0" },
    },
  };
}
`);

writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
import Harness from ${JSON.stringify(harness)};
mount(Harness, { target: document.body });
`);

const mockModules = {
  name: "settings-pages-test-mocks",
  enforce: "pre",
  resolveId(source, importer) {
    if (source.endsWith("/lib/desktop/client.js") || (source === "./client.js" && importer?.endsWith("/lib/desktop/machine.svelte.js"))) return clientMock;
    return null;
  },
};

await build({
  configFile: false,
  root: join(root, "web"),
  logLevel: "error",
  plugins: [mockModules, svelte(), tailwindcss()],
  // One file: the dialog reaches modules that import lazily, and the server
  // below serves nothing but the bundle and its stylesheet.
  build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "check.js", cssFileName: "check" }, rollupOptions: { output: { codeSplitting: false } } },
});

const page = `<!doctype html><html data-theme="librepaper"><head><meta charset="utf-8"><link rel="stylesheet" href="/check.css"><title>settings pages check</title></head><body><script type="module" src="/check.js"></script></body></html>`;
// Inside the desktop app the page global exists; the plain page is a browser.
const desktopPage = page.replace("<body>", "<body><script>window.__LIBREPAPER_DESKTOP__ = { base: 'x', version: 'test' }</script>");
const signOuts = [];
let storageRequests = 0;
let releaseStorageRefresh;
const heldStorageRefresh = new Promise((resolve) => { releaseStorageRefresh = resolve; });
const server = createServer((request, response) => {
  if (request.url === "/auth/logout-all") {
    signOuts.push([request.method, request.headers["x-librepaper-client"]]);
    response.setHeader("content-type", "application/json");
    response.statusCode = signOuts.length === 1 ? 503 : 200;
    response.end(JSON.stringify({ logged_out: response.statusCode === 200, revoked: response.statusCode === 200 }));
    return;
  }
  if (request.url === "/api/account/storage") {
    storageRequests += 1;
    const payload = JSON.stringify({ usage: {
      chargedBytes: storageRequests === 1 ? 4096 : 1024, hardQuotaBytes: 1048576,
      documents: [{ id: "test", slug: "test", title: "Test document", figureBytes: 0, archiveBytes: 0,
        historyBytes: storageRequests === 1 ? 4096 : 1024, resultsBytes: 0 }],
    } });
    const send = () => { response.setHeader("content-type", "application/json"); response.end(payload); };
    if (storageRequests === 2) void heldStorageRefresh.then(send);
    else send();
    return;
  }
  if (request.url === "/api/documents/test/history/trim") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ historyBytes: 1024 }));
    return;
  }
  if (request.url === "/check.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(readFileSync(join(output, "check.js")));
    return;
  }
  if (request.url === "/check.css") {
    response.setHeader("content-type", "text/css");
    response.end(readFileSync(join(output, "check.css")));
    return;
  }
  response.setHeader("content-type", "text/html");
  response.end(request.url.startsWith("/plain") ? page : desktopPage);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const debugPort = await freePort();
let b;

try {
  b = await browser("chromium", join(temporary, "chrome"), debugPort);
  await b.navigate(`http://127.0.0.1:${port}/`);
  const heading = () => b.evaluate(`document.querySelector(".settings-category")?.textContent.trim() || ""`);
  const present = (ids) => b.evaluate(`JSON.stringify(${JSON.stringify(ids)}.filter((id) => document.querySelector(".settings-body #" + id)))`).then(JSON.parse);
  const show = async (pageId, format, says) => {
    await b.evaluate(`window.show(${JSON.stringify(pageId)})`);
    await until(`${says} page for ${format}`, () => heading().then((text) => text === says), 5000);
  };
  const subheads = () => b.evaluate(`JSON.stringify([...document.querySelectorAll(".settings-body .settings-subhead")].map((node) => node.textContent.trim()))`).then(JSON.parse);
  const capture = async (name) => {
    if (!screenshotDir) return;
    for (const [size, width] of [["desktop", 1280], ["mobile", 390]]) {
      await b.resize(width, 900);
      await b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const shot = await b.command("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(screenshotDir, `${name}-${size}.png`), Buffer.from(shot.data, "base64"));
      assert.equal(await b.evaluate("document.querySelector('.settings-body').scrollWidth <= document.querySelector('.settings-body').clientWidth + 1"), true, `${name} fits ${size} width`);
    }
    await b.resize(1280, 900);
  };
  const everything = ["render-latex-preview", "render-latex-engine", "render-latex-where", "render-latex-files", "render-typst-preview", "render-typst-where", "render-markdown-preview", "render-markdown-where", "render-quarto-preview", "render-quarto-html", "render-quarto-pdf", "render-quarto-docx", "render-typst-pdf", "render-accessibility-check",
    "tools-programs", "tools-latexmk", "tools-typst", "tools-quarto", "tools-zotero",
    "tools-activity", "diagnostics-report",
    "remote-status", "remote-address", "storage-account", "account-sessions", "account-erase"];
  // Every format is in the browser, so only Quarto, which has no browser engine, shows its commands.
  const renderingRows = ["render-latex-preview", "render-latex-engine", "render-latex-where", "render-latex-files", "render-typst-preview", "render-typst-where", "render-markdown-preview", "render-markdown-where", "render-quarto-preview", "render-quarto-html", "render-quarto-pdf", "render-quarto-docx", "render-accessibility-check"];
  const renderingSections = ["LaTeX", "Typst", "Markdown", "Quarto", "Accessibility"];

  // The navigation, in order, for a visitor on a Quarto document.
  await until("harness mounted", () => b.evaluate("typeof window.show === \"function\""), 10000);
  await show("rendering", "quarto", "Rendering");
  assert.deepEqual(JSON.parse(await b.evaluate(`JSON.stringify([...document.querySelectorAll(".settings-nav-item")].map((node) => node.textContent.trim()))`)),
    ["General", "Editor", "Rendering", "Tools", "AI agents", "Backups", "Account"]);

  // Settings is a page, not a card: it covers the window, Back closes it and
  // so does Escape.
  assert.equal(await b.evaluate(`(() => { const r = document.querySelector(".modal-page").getBoundingClientRect(); return r.top === 0 && r.left === 0 && r.width === innerWidth && r.height === innerHeight; })()`), true, "settings covers the window");
  assert.equal(await b.evaluate(`(() => { const r = document.querySelector(".modal-page-body").getBoundingClientRect(); return r.left === 0 && r.width === innerWidth; })()`), true, "the settings body uses the full width");
  assert.equal(await b.evaluate(`document.querySelector(".modal-back")?.textContent.trim()`), "Back");
  await b.evaluate(`document.querySelector(".modal-back").click()`);
  await until("Back closes settings", () => b.evaluate(`!document.querySelector('[role="dialog"][data-state="open"]')`), 5000);
  await show("rendering", "quarto", "Rendering");
  // The dialog listens for Escape a moment after it opens, so press until it closes.
  await until("Escape closes settings", async () => {
    await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await b.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    return b.evaluate(`!document.querySelector('[role="dialog"][data-state="open"]')`);
  }, 5000);
  await show("rendering", "quarto", "Rendering");

  // Rendering shows one section per format, with the global build options visible in each.
  await until("the Quarto command rows", () => present(["render-quarto-docx"]).then((found) => found.length === 1), 5000);
  assert.deepEqual(await present(everything), renderingRows);
  assert.deepEqual(await subheads(), renderingSections);
  assert.equal(await b.evaluate(`document.querySelector(".settings-group-title") === null`), true);
  // The programs the desktop app finds live on the Tools page, not here.
  assert.equal(await b.evaluate(`[...document.querySelectorAll(".settings-body .setting-status-pill")].some((pill) => /Running|Not running|Needs approval|Blocked|Update needed/.test(pill.textContent))`), false, "Rendering has no program status pill");
  await capture("rendering-connected");
  if (screenshotDir) {
    await b.evaluate("document.querySelector('.settings-body').scrollTop = document.querySelector('.settings-body').scrollHeight");
    await capture("rendering-bottom");
    await b.evaluate("document.querySelector('.settings-body').scrollTop = 0");
  }
  // Quarto has no browser engine, so it has no choice of where to render, and
  // its commands show with whether the program was found. The profile and
  // parameters are part of the command now.
  assert.equal(await b.evaluate(`document.querySelector('[aria-label="Quarto renders in"]') === null`), true);
  assert.equal(await b.evaluate(`document.querySelector('[aria-label="Quarto profile"]') === null && document.querySelector('[aria-label="Quarto parameters"]') === null`), true);
  await until("the Quarto commands load", () => b.evaluate(`document.querySelector('#render-quarto-html [aria-label="HTML command for quarto"]')?.value === "quarto render {input} --to html"`), 5000);
  assert.match(await b.evaluate(`document.querySelector("#render-quarto-pdf .setting-status-pill")?.textContent`), /Found · 1\.6\.0/);
  assert.equal(await b.evaluate(`document.querySelector("#render-quarto-html").textContent.includes("The tool may download packages")`), false, "the note is once for the format");
  assert.match(await b.evaluate(`document.querySelector(".settings-body").textContent`), /The tool may download packages on its own\./);

  // The other formats start in the browser, and choosing this computer shows
  // one command row for each output the format has.
  assert.equal(await b.evaluate(`document.querySelector('[aria-label="Typst renders in"]').value`), "browser");
  assert.equal(await b.evaluate(`document.querySelector("#render-typst-pdf") === null`), true, "no command row while Typst renders in the browser");
  const applied = await b.evaluate("window.applied.length");
  await b.evaluate(`(() => { const select = document.querySelector('[aria-label="Typst renders in"]'); select.value = "local"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await until("the Typst command row", () => present(["render-typst-pdf"]).then((found) => found.length === 1), 5000);
  assert.equal(await b.evaluate("window.applied.length"), applied + 1, "the choice reaches the reader");
  assert.equal(await b.evaluate("window.applied.at(-1).backend"), "local");
  assert.equal(await b.evaluate(`document.querySelector("#render-latex-pdf") === null`), true, "LaTeX is still in the browser");
  await b.evaluate(`(() => { const select = document.querySelector('[aria-label="Typst renders in"]'); select.value = "browser"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await until("the Typst command row goes", () => present(["render-typst-pdf"]).then((found) => found.length === 0), 5000);

  // The same sections remain visible for all formats.
  await show("rendering", "typst", "Rendering");
  assert.deepEqual(await present(everything), renderingRows);
  assert.deepEqual(await subheads(), renderingSections);
  await show("rendering", "latex", "Rendering");
  await until("the LaTeX rows", () => present(["render-latex-files"]).then((found) => found.length === 1), 5000);
  assert.deepEqual(await present(everything), renderingRows);
  assert.deepEqual(await subheads(), renderingSections);
  await show("rendering", "html", "Rendering");
  assert.deepEqual(await subheads(), renderingSections);
  assert.ok((await present(everything)).includes("render-latex-files"));

  // The Tools page is the programs on this computer: the ones the render
  // commands start, and Zotero, which feeds a document without building it.
  // The commands themselves are on the Rendering page. The version sits
  // beside the title.
  await show("tools", "quarto", "Tools");
  await until("the program rows", () => present(["tools-zotero"]).then((found) => found.length === 1), 5000);
  await capture("tools");
  assert.deepEqual(await present(everything), ["tools-programs", "tools-latexmk", "tools-typst", "tools-quarto", "tools-zotero"], "nothing runs, so no Activity section");
  assert.deepEqual(await subheads(), ["Programs"], "nothing running, so only Programs");
  assert.equal(await b.evaluate(`document.querySelector(".settings-scope")?.textContent.trim()`), "Version 1.0.0 · This computer");
  assert.match(await b.evaluate(`document.querySelector("#tools-zotero .setting-status-pill")?.textContent`), /Available · 7\.0/);
  assert.match(await b.evaluate(`document.querySelector("#tools-typst .setting-status-pill")?.textContent`), /Available · 0\.13\.0/);
  assert.equal(await b.evaluate(`document.querySelector(".tool-row-toggle")`), null, "no program has a command to edit here");

  // The desktop app offers its Diagnostics page with Open logs among the buttons.
  await show("general", "quarto", "General");
  assert.equal(await b.evaluate(`document.querySelector("#diagnostics-report .diagnostics-buttons")?.textContent.includes("Open logs")`), true, "the desktop app offers Open logs");

  // A visitor's Account page is the server; storage and erasure need an account.
  await show("account", "quarto", "Account");
  await capture("account");
  assert.deepEqual(await present(everything), ["remote-status", "remote-address"]);
  assert.match(await b.evaluate(`document.querySelector("#remote-status .setting-status-pill")?.textContent`), /Connected/);
  assert.match(await b.evaluate(`document.querySelector("#remote-status").textContent`), /Remote connection/);

  // In a browser the desktop app pages give one notice and the rendering
  // choices stay editable.
  await b.navigate(`http://127.0.0.1:${port}/plain`);
  await until("harness mounted in a browser", () => b.evaluate("typeof window.show === \"function\""), 10000);
  await show("rendering", "quarto", "Rendering");
  await capture("rendering-browser");
  assert.deepEqual(await subheads(), renderingSections);
  await until("browser rendering settings", () => present(["render-latex-engine"]).then((found) => found.length === 1), 5000);
  assert.equal(await b.evaluate(`document.querySelector('[aria-label="LaTeX engine"]').disabled`), false);
  // This computer is not an option in a browser, and Quarto's commands cannot be edited.
  assert.equal(await b.evaluate(`document.querySelector('[aria-label="Typst renders in"]') === null`), true);
  assert.equal(await b.evaluate(`document.querySelector("#render-quarto-html") === null`), true);
  for (const [pageId, says] of [["tools", "Tools"], ["agents", "AI agents"], ["backups", "Backups"]]) {
    await show(pageId, "quarto", says);
    await until(`the browser notice on ${says}`, () => b.evaluate(`Boolean(document.querySelector(".settings-body .desktop-only a"))`), 5000);
    assert.equal(await b.evaluate(`document.querySelector(".settings-body .desktop-only-message").textContent.trim()`), "This needs the LibrePaper desktop app.");
    assert.equal(await b.evaluate(`document.querySelector(".settings-body .desktop-only a")?.getAttribute("href")`), "https://librepaper.org/desktop-app.html", `${says} links the install page`);
    assert.match(await b.evaluate(`document.querySelector(".settings-body .desktop-only a[href^='librepaper://open?url=']")?.textContent || ""`), /Open in the desktop app/);
    assert.equal(await b.evaluate(`document.querySelector("#render-quarto-html") === null`), true, `${says} shows no command fields in a browser`);
  }
  await capture("tools-browser");

  await show("general", "quarto", "General");
  assert.equal(await b.evaluate(`document.querySelector("#general-close") === null`), true, "a browser is not offered the window close choice");
  assert.equal(await b.evaluate(`[...document.querySelectorAll("#diagnostics-report button")].some((node) => node.textContent.trim() === "Copy diagnostics")`), true, "the panel has Copy diagnostics");
  await b.evaluate(`document.querySelector("#diagnostics-report details summary").click()`);
  await until("the report fills", () => b.evaluate(`/## App/.test(document.querySelector("#diagnostics-report textarea").value) && /## Environment/.test(document.querySelector("#diagnostics-report textarea").value)`), 5000);

  // Trimming updates the document row immediately while the refreshed account
  // snapshot is still in flight.
  await b.navigate(`http://127.0.0.1:${port}/quota`);
  await until("quota page loads", () => b.evaluate(`document.querySelector("#storage-documents .doc-row .doc-total")?.textContent.trim() === "4 KiB"`), 5000);
  await b.evaluate(`document.querySelector('[aria-label="Trim history for Test document"]').click()`);
  await until("trim confirmation opens", () => b.evaluate(`Boolean(document.querySelector('[role="dialog"]'))`), 5000);
  assert.doesNotMatch(await b.evaluate(`document.querySelector('.trim-list').textContent`), /4 KiB/);
  await b.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === "Trim history").click()`);
  const rowShowsBothSizes = () => b.evaluate(`
    document.querySelector(".doc-row .doc-total")?.textContent.trim() === "1 KiB" &&
    /4 KiB.*1 KiB/.test(document.querySelector('.doc-row [role="status"]')?.textContent)
  `);
  await until("trim updates row before refresh", rowShowsBothSizes, 5000);
  releaseStorageRefresh();
  await until("trim refresh completes", () => b.evaluate(`document.querySelector("#storage-account").textContent.includes("1 KiB of")`), 5000);
  assert.equal(await rowShowsBothSizes(), true);

  // Only a confirmed account-wide sign-out clears local data and leaves.
  await b.navigate(`http://127.0.0.1:${port}/plain/account`);
  await until("signed-in harness", () => b.evaluate("typeof window.show === 'function'"), 5000);
  await show("account", "quarto", "Account");
  const clickSession = (selector) => b.evaluate(`document.querySelector("#account-sessions " + ${JSON.stringify(selector)}).click()`);
  await b.evaluate(`localStorage.setItem("librepaper-keys", "test")`);
  await clickSession("button");
  assert.match(await b.evaluate(`document.querySelector("#account-sessions").textContent`), /agent tokens/);
  await clickSession("button");
  assert.deepEqual(signOuts, []);
  await clickSession("button");
  await clickSession(".lp-control-danger");
  await until("failed sign-out reported", () => b.evaluate(`Boolean(document.querySelector("#account-sessions [role=alert]"))`), 5000);
  assert.equal(await b.evaluate(`localStorage.getItem("librepaper-keys")`), "test");
  await clickSession(".lp-control-danger");
  await until("signed out", () => b.evaluate(`location.pathname + location.search === "/auth/login?signed_out=1"`), 5000);
  assert.deepEqual(signOuts, [["POST", "shell"], ["POST", "shell"]]);
  assert.equal(await b.evaluate(`localStorage.getItem("librepaper-keys") === null`), true);

  console.log("settings-pages-browser: Rendering shows one section per format with a default preview and, in the desktop app, where it renders and its commands, Tools lists the programs, a browser gets one notice on each desktop page, and a browser has Diagnostics on General");
} finally {
  if (b) await b.close();
  server.close();
  removeTemporary(temporary);
}
