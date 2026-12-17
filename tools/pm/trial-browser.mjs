import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "../../web/tests/helpers/browser-executable.mjs";

// Uses an already-built standalone dist; never builds or modifies artifacts.
const root = fileURLToPath(new URL("./dist/", import.meta.url));
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
    if (!file.startsWith(root.endsWith(sep) ? root : root + sep) || !(await stat(file)).isFile()) throw Error();
    response.setHeader("Content-Type", file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
let browser;
try {
  await stat(resolve(root, "index.html"));
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  browser = await chromium.launch({ executablePath: requireChromiumExecutable(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  for (const format of ["latex", "typst", "latex", "typst"]) {
    await page.locator("#format-select").selectOption(format);
    const editor = page.locator("#visual-editor .ProseMirror");
    await editor.waitFor({ state: "visible" });
    await page.locator("#source-toggle").click();
    const field = page.locator("#source-editor");
    const original = await field.inputValue();
    await page.locator("#close-source").click();
    const paragraph = editor.locator("p").filter({ hasText: /\S/ }).first();
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Trialword");
    await page.locator("#source-toggle").click();
    const typed = await field.inputValue();
    assert.notEqual(typed, original);
    assert.equal(typed.includes("Trialword"), true);
    await page.locator("#close-source").click();
    await page.keyboard.press("Control+z");
    await page.locator("#source-toggle").click();
    assert.equal(await field.inputValue(), original, `${format}: typing undo restores native source`);
    await page.locator("#close-source").click();
    await page.keyboard.press("Control+y");
    await page.locator("#source-toggle").click();
    assert.equal(await field.inputValue(), typed, `${format}: typing redo restores native source`);
    const replacement = typed.replace("Trialword", "Inspectorword");
    await field.fill(replacement);
    await page.locator("#apply-source").click();
    assert.equal(await field.inputValue(), replacement);
    await page.locator("#close-source").click();
    await page.keyboard.press("Control+z");
    await page.locator("#source-toggle").click();
    assert.equal(await field.inputValue(), typed, `${format}: inspector apply is independently undoable`);
    await page.locator("#close-source").click();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server.listening) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
}
