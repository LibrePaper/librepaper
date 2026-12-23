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
import { setHostSwitches } from ${JSON.stringify(join(root, "web/src/lib/host-switches.js"))};
setHostSwitches({ dropbox: { app_key: "test-key" } });
window.__LIBREPAPER_DESKTOP__ = { base: location.origin + "/__lp/", version: "test", protocol: { oldest: 3, current: "3.7.0" } };
window.calls = [];
window.mock = { connected: false, root: null, pending_id: null, missing: false,
  rows: [], review_token: "review-1", empty_target: false };
const status = () => {
  const { connected, root, pending_id, missing } = window.mock;
  return { connected, root, pending: Boolean(pending_id), signed_in: true, ...(pending_id && { pending_id }), ...(missing && { missing }) };
};
_testing.inject({ fetch: async (input, init = {}) => {
  const step = new URL(input).pathname.split("/folders/")[1];
  const body = JSON.parse(init.body || "{}");
  window.calls.push({ step, body });
  let result;
  if (step === "status") result = status();
  else if (step === "choose") { Object.assign(window.mock, { connected: true, root: "/home/you/paper", missing: false }); result = status(); }
  else if (step === "check") result = { review_token: window.mock.review_token, rows: structuredClone(window.mock.rows), empty_target: window.mock.empty_target };
  else if (step === "file") result = { oldText: "before", newText: "after" };
  else if (step === "ignore/read") result = { text: "build/", revision: "ignore-r1" };
  else if (step === "ignore/save") result = { text: body.text, revision: "ignore-r2" };
  else if (step === "disconnect") { window.mock.connected = false; window.mock.root = null; result = status(); }
  else if (step === "retry") { window.mock.pending_id = null; result = status(); }
  else result = status();
  return Response.json(result);
} });
window.component = createClassComponent({ component: Git, target: document.body, props: {
  open: true, desktop: true, slug: "paper", revision: "r1", pending: false,
  onfile: async (file) => { window.openedFile = file; window.openedFileResult = await file.read(); },
} });
`);

let server;
let tab;
try {
  await build({
    configFile: false,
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
  await until("desktop folder provider selected", () => tab.evaluate("[...document.querySelectorAll('.sync-target button')].some((item) => item.textContent.trim() === 'Choose folder' && !item.disabled)"), 5000);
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
  const pushReady = () => tab.evaluate("[...document.querySelectorAll('button')].some((item) => item.textContent.includes('Push') && !item.disabled)");
  const checks = () => tab.evaluate("window.calls.filter((call) => call.step === 'check').length");
  await until("outgoing folder transfer present after the pull", pushReady, 5000);
  // The pulled files reach the editor after the transfer answered. The panel
  // compares again by itself, so the person is not asked to.
  const checked = await checks();
  await tab.evaluate("window.component.$set({ revision: 'r1-pulled' })");
  await until("comparison made for the pulled files", async () => await checks() === checked + 1 && await pushReady(), 5000);
  await tab.evaluate(`([...document.querySelectorAll('button')].find((item) => item.textContent.includes('Push'))).click()`);
  await until("deletion confirmation shown", () => tab.evaluate("document.querySelector('[role=dialog][data-state=open]')?.textContent.includes('gone.md') ?? false"), 3000);
  await tab.evaluate(`([...document.querySelectorAll('[role=dialog][data-state=open] button')].find((item) => item.textContent.includes('Push'))).click()`);
  await until("reviewed folder transfer applied", () => tab.evaluate("window.calls.filter((call) => call.step === 'apply').length === 2"), 5000);
  const applied = await tab.evaluate("window.calls.filter((call) => call.step === 'apply')[1].body");
  assert.equal(applied.review_token, "review-2");
  assert.equal(applied.direction, "toTarget");
  assert.ok(applied.reviewed_deletions.includes("gone.md"));
  assert.ok(applied.leave.includes("conflict.md"));

  // A review becomes stale when the project revision advances.
  await tab.evaluate(`window.mock.rows = [{ path: 'next.md', kind: 'export', local: true, remote: false }]; window.mock.review_token = 'review-3';`);
  const refresh = async () => {
    await until("folder panel idle", () => tab.evaluate("document.querySelector('.sync-target-menu button[aria-label=\"Check for changes\"]')?.disabled === false"), 5000);
    await tab.evaluate("document.querySelector('.sync-target-menu button[aria-label=\"Check for changes\"]').click()");
  };
  await refresh();
  await until("new folder review loaded", () => tab.evaluate("document.body.innerText.includes('next.md')"), 5000);
  await tab.evaluate("window.component.$set({ revision: 'r2' })");
  // A quiet line says so. Nothing is checked until the person comes back to the panel.
  const outdated = () => tab.evaluate("document.body.innerText.includes('Your latest edits are not in this list yet') && !document.querySelector('.sync-target .lp-text-warning')");
  await until("out of date list announced quietly", outdated, 3000);
  assert.equal(await tab.evaluate("[...document.querySelectorAll('button')].some((item) => item.textContent.includes('Push') && !item.disabled)"), false);
  const beforeReturn = await checks();
  const comeBack = () => tab.evaluate("document.querySelector('.sync-target').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))");
  // Edits on their way to the server hold the check back until they are saved.
  await tab.evaluate("window.component.$set({ pending: true })");
  await comeBack();
  await until("check waiting for the save", () => tab.evaluate("document.body.innerText.includes('Checking files')"), 3000);
  assert.equal(await checks(), beforeReturn, "neither the edit nor the return checks before the save");
  await tab.evaluate("window.component.$set({ pending: false })");
  await until("one check after the save", async () => await checks() === beforeReturn + 1 && await pushReady(), 5000);
  await comeBack();
  assert.equal(await checks(), beforeReturn + 1, "an up to date list is not checked again");

  // Ignore is the same real panel and uses the folder revision for saving.
  await tab.evaluate("window.component.$set({ revision: 'r1' }); document.getElementById('git-tab-ignore').click()");
  await until("folder ignore tab loaded", () => tab.evaluate("Boolean(document.querySelector('#sync-ignore-editor'))"), 5000);
  assert.equal(await tab.evaluate("document.querySelector('#sync-ignore-editor').value"), "build/");
  await tab.evaluate(`const editor = document.querySelector('#sync-ignore-editor'); editor.value = 'build/\\nnotes.md'; editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await click("Save");
  await until("folder ignore saved", () => tab.evaluate("window.calls.some((call) => call.step === 'ignore/save')"), 5000);
  assert.equal(await tab.evaluate("window.calls.find((call) => call.step === 'ignore/save').body.revision"), "ignore-r1");

  // An interrupted send stands in the way until it is settled under its own id.
  await tab.evaluate("document.getElementById('git-tab-sync').click()");
  await tab.evaluate("window.mock.pending_id = 'pending-7'");
  await refresh();
  const panelText = (part) => tab.evaluate(`document.querySelector('.sync-target').textContent.includes(${JSON.stringify(part)})`);
  await until("interrupted folder sync shown", () => panelText("An interrupted sync needs to finish"), 5000);
  assert.equal(await panelText("next.md"), false, "a pending sync hides the comparison");
  await until("folder recovery offered", () => tab.evaluate("[...document.querySelectorAll('.sync-target button')].some((item) => item.textContent.trim() === 'Retry' && !item.disabled)"), 5000);
  await click("Retry");
  await until("folder compared again after the recovery", () => panelText("next.md"), 5000);
  assert.deepEqual(await tab.evaluate("window.calls.filter((call) => call.step === 'retry').map((call) => call.body.pending_id)"), ["pending-7"]);
  assert.equal(await panelText("An interrupted sync"), false);

  // A folder that is gone can be replaced.
  await tab.evaluate("window.mock.missing = true");
  await refresh();
  await until("missing folder shown", () => panelText("Linked folder unavailable."), 5000);
  assert.equal(await panelText("next.md"), false, "a missing folder hides the comparison");
  const choices = await tab.evaluate("window.calls.filter((call) => call.step === 'choose').length");
  await until("folder change offered", () => tab.evaluate("[...document.querySelectorAll('.sync-target button')].some((item) => item.textContent.trim() === 'Change folder' && !item.disabled)"), 5000);
  await click("Change folder");
  await until("replacement folder compared", () => panelText("next.md"), 5000);
  assert.equal(await tab.evaluate("window.calls.filter((call) => call.step === 'choose').length"), choices + 1);
} finally {
  await tab?.close();
  server?.close();
  removeTemporary(temporary);
}
