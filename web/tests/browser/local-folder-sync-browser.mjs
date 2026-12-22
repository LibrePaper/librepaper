// Desktop Local folder Sync: the real Svelte panel runs against a small mock
// of the companion routes, while the folder chooser call records native intent.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { loroAlias } from "../helpers/loro.mjs";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-local-folder-browser-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import Git from ${JSON.stringify(join(root, "web/src/components/reader/Git.svelte"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};
import { _testing } from ${JSON.stringify(join(root, "web/src/lib/desktop/client.js"))};
window.__LIBREPAPER_DESKTOP__ = { base: location.origin + "/__lp/", version: "test", protocol: { oldest: 3, current: "3.7.0" } };
window.calls = [];
window.mock = { connected: false, root: null, pending: false, signed_in: true,
  rows: [], review_token: "review-1", empty_target: false };
_testing.inject({ fetch: async (input, init = {}) => {
  const step = new URL(input).pathname.split("/folders/")[1];
  const body = JSON.parse(init.body || "{}");
  window.calls.push({ step, body });
  let result;
  if (step === "status") result = { connected: window.mock.connected, root: window.mock.root, pending: window.mock.pending, signed_in: true };
  else if (step === "choose") { window.mock.connected = true; window.mock.root = "/home/you/paper"; result = { connected: true, root: window.mock.root, pending: false, signed_in: true }; }
  else if (step === "check") result = { review_token: window.mock.review_token, rows: structuredClone(window.mock.rows), empty_target: window.mock.empty_target };
  else if (step === "file") result = { oldText: "before", newText: "after" };
  else if (step === "ignore/read") result = { text: "build/", revision: "ignore-r1" };
  else if (step === "ignore/save") result = { text: body.text, revision: "ignore-r2" };
  else if (step === "apply") result = { connected: true, root: window.mock.root, pending: false, signed_in: true };
  else if (step === "disconnect") { window.mock.connected = false; window.mock.root = null; result = { connected: false, root: null, pending: false, signed_in: true }; }
  else result = { connected: true, root: window.mock.root, pending: false, signed_in: true };
  return Response.json(result);
} });
window.component = createClassComponent({ component: Git, target: document.body, props: {
  open: true, desktop: true, slug: "paper", revision: "r1", pending: false,
  web: { state: {}, refresh: async () => {} },
  onfile: async (file) => { window.openedFile = file; window.openedFileResult = await file.read(); },
} });
`);

let server;
let tab;
try {
  await build({
    configFile: false, define: { "import.meta.env.VITE_DROPBOX_APP_KEY": JSON.stringify("test-key") },
    root: join(root, "web"), resolve: { alias: loroAlias }, logLevel: "error",
    plugins: [svelte(), tailwindcss()],
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "check.js", cssFileName: "check" }, rollupOptions: { output: { codeSplitting: false } } },
  });
  server = createServer((request, response) => {
    if (request.url === "/check.js") { response.setHeader("content-type", "text/javascript"); response.end(readFileSync(join(output, "check.js"))); }
    else if (request.url === "/check.css") { response.setHeader("content-type", "text/css"); response.end(readFileSync(join(output, "check.css"))); }
    else { response.setHeader("content-type", "text/html"); response.end('<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/check.css"></head><body><script type="module" src="/check.js"></script></body></html>'); }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${server.address().port}/`;
  tab = await browser("chromium", join(temporary, "chrome"), 26000 + Math.floor(Math.random() * 1000));
  await tab.resize(1100, 850);
  await tab.navigate(address);
  await until("desktop provider picker loaded", () => tab.evaluate("Boolean(document.querySelector('.sync-provider select'))"), 10000);

  const click = async (label) => tab.evaluate(`(() => { const node = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!node) throw new Error('missing button: ' + ${JSON.stringify(label)}); node.click(); })()`);
  await tab.evaluate(`document.querySelector('.sync-provider select').value = 'folder'; document.querySelector('.sync-provider select').dispatchEvent(new Event('change', { bubbles: true }));`);
  await until("desktop folder provider selected", () => tab.evaluate("Boolean(document.querySelector('.folder-panel'))"), 5000);
  await tab.evaluate(`window.mock.rows = [
    { path: 'incoming.md', kind: 'import', local: false, remote: true },
    { path: 'outgoing.md', kind: 'export', local: true, remote: false },
    { path: 'conflict.md', kind: 'conflict', local: true, remote: true },
    { path: 'gone.md', kind: 'deletedLocal', local: false, remote: true }
  ]; window.mock.review_token = 'review-2';`);
  await click("Choose folder");
  await until("native folder selection checked", () => tab.evaluate("window.calls.some((call) => call.step === 'choose') && window.calls.some((call) => call.step === 'check')"), 5000);
  assert.equal(await tab.evaluate("window.calls.find((call) => call.step === 'choose').body.project"), `${address.replace(/\/$/, "")}/docs/paper`);

  // A mixed review shows the real diff action, conflict choices, and both skip
  // and bulk controls. A local conflict choice is sent with the named transfer.
  await until("folder review loaded", () => tab.evaluate("document.body.innerText.includes('incoming.md')"), 5000);
  await tab.evaluate(`document.querySelector('[name="folder-conflict-file-conflict.md"][value="skip"]').click()`);
  assert.equal(await tab.evaluate(`document.querySelector('[name="folder-conflict-file-conflict.md"]:checked')?.value`), "skip", "the conflict can be skipped");
  await tab.evaluate(`document.querySelector('[name="folder-conflict-all"][value="local"]').click()`);
  assert.equal(await tab.evaluate(`document.querySelector('[name="folder-conflict-file-conflict.md"]:checked')?.value`), "local", "bulk choice selects the local side");
  await tab.evaluate(`document.querySelector('[name="folder-conflict-file-conflict.md"][value="skip"]').click()`);
  assert.equal(await tab.evaluate(`document.querySelector('[name="folder-conflict-file-conflict.md"]:checked')?.value`), "skip", "the conflict can be left untouched after a bulk choice");
  await tab.evaluate(`document.querySelector('button[aria-label*="conflict.md"]').click()`);
  await until("folder diff callback opened", () => tab.evaluate("Boolean(window.openedFile)"), 3000);
  await until("folder diff read", () => tab.evaluate("Boolean(window.openedFileResult) && window.calls.some((call) => call.step === 'file')"), 3000);
  assert.deepEqual(await tab.evaluate("window.openedFileResult"), { old: "before", new: "after" });

  // Pull uses the chosen version name and preserves the skipped conflict.
  await tab.evaluate("document.querySelector('.sync-pull .more').click()");
  assert.equal(await tab.evaluate("Boolean(document.querySelector('.sync-pull input'))"), true, "the pull has an editable version name");
  await tab.evaluate(`(() => { const field = document.querySelector('.sync-pull input'); field.value = 'Import notes'; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await tab.evaluate(`([...document.querySelectorAll('button')].find((item) => item.textContent.includes('Pull'))).click()`);
  await until("named folder pull applied", () => tab.evaluate("window.calls.filter((call) => call.step === 'apply').length === 1"), 5000);
  const pulled = await tab.evaluate("window.calls.find((call) => call.step === 'apply').body");
  assert.equal(pulled.direction, "toProject");
  assert.equal(pulled.message, "Import notes");
  assert.ok(pulled.leave.includes("conflict.md"));

  // A selected deletion asks first; confirming applies with the reviewed token.
  const push = await tab.evaluate(`([...document.querySelectorAll('button')].find((item) => item.textContent.includes('Push')) || {}).textContent`);
  assert.ok(push?.includes("Push"), "the outgoing folder transfer is present");
  await tab.evaluate(`([...document.querySelectorAll('button')].find((item) => item.textContent.includes('Push'))).click()`);
  await until("deletion confirmation shown", () => tab.evaluate("Boolean(document.querySelector('[role=dialog]'))"), 3000);
  await tab.evaluate(`([...document.querySelectorAll('[role=dialog] button')].find((item) => item.textContent.includes('Push'))).click()`);
  await until("reviewed folder transfer applied", () => tab.evaluate("window.calls.filter((call) => call.step === 'apply').length === 2"), 5000);
  const applied = await tab.evaluate("window.calls.filter((call) => call.step === 'apply')[1].body");
  assert.equal(applied.review_token, "review-2");
  assert.equal(applied.direction, "toTarget");
  assert.ok(applied.reviewed_deletions.includes("gone.md"));
  assert.ok(applied.leave.includes("conflict.md"));

  // A pending review becomes stale when the project revision advances.
  await tab.evaluate(`window.mock.rows = [{ path: 'next.md', kind: 'export', local: true, remote: false }]; window.mock.review_token = 'review-3';`);
  await tab.evaluate("document.querySelector('.folder-header button[aria-label=\"Check for changes\"]').click()");
  await until("new folder review loaded", () => tab.evaluate("document.body.innerText.includes('next.md')"), 5000);
  await tab.evaluate("window.component.$set({ revision: 'r2' })");
  await until("stale review shown", () => tab.evaluate("document.body.innerText.includes('changed') || document.body.innerText.includes('review')"), 3000);
  assert.equal(await tab.evaluate("[...document.querySelectorAll('button')].some((item) => item.textContent.includes('Push') && !item.disabled)"), false);

  // Ignore is the same real panel and uses the folder revision for saving.
  await tab.evaluate("window.component.$set({ revision: 'r1' }); document.getElementById('git-tab-ignore').click()");
  await until("folder ignore tab loaded", () => tab.evaluate("Boolean(document.querySelector('#sync-ignore-editor'))"), 5000);
  assert.equal(await tab.evaluate("document.querySelector('#sync-ignore-editor').value"), "build/");
  await tab.evaluate(`const editor = document.querySelector('#sync-ignore-editor'); editor.value = 'build/\\nnotes.md'; editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await click("Save");
  await until("folder ignore saved", () => tab.evaluate("window.calls.some((call) => call.step === 'ignore/save')"), 5000);
  assert.equal(await tab.evaluate("window.calls.find((call) => call.step === 'ignore/save').body.revision"), "ignore-r1");
} finally {
  await tab?.close();
  server?.close();
  removeTemporary(temporary);
}
