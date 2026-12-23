// Desktop Git branch Sync (experiment): the real Svelte panel runs against a
// scripted mock of the branch/* companion routes.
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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-branch-browser-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import Git from ${JSON.stringify(join(root, "web/src/components/reader/Git.svelte"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};
import { _testing } from ${JSON.stringify(join(root, "web/src/lib/desktop/client.js"))};
import { setHostSwitches } from ${JSON.stringify(join(root, "web/src/lib/host-switches.js"))};
setHostSwitches({ dropbox: { app_key: "test-key" } });
window.__LIBREPAPER_DESKTOP__ = { base: location.origin + "/__lp/", version: "test", protocol: { oldest: 3, current: "3.8.0" } };
window.calls = [];
window.mock = { connected: false, url: null, branch: null, local: false, rows: [], uncommitted: null, review_token: "review-1", applyError: null, unsynced: null };
const status = () => {
  const { connected, url, branch, local } = window.mock;
  return { connected, signed_in: true, pending: false, ...(connected && { url, branch, ...(local && { local }) }) };
};
_testing.inject({ fetch: async (input, init = {}) => {
  const step = new URL(input).pathname.split("/branch/")[1];
  const body = JSON.parse(init.body || "{}");
  window.calls.push({ step, body });
  let result;
  if (step === "connect" && body.folder) { Object.assign(window.mock, { connected: true, local: true, url: "/home/me/papers/thesis", branch: "main" }); result = status(); }
  else if (step === "connect") { Object.assign(window.mock, { connected: true, local: false, url: body.url ?? window.mock.url, branch: body.branch ?? "main" }); result = status(); }
  else if (step === "branches") result = { branches: ["main", "draft"], default: "main" };
  else if (step === "check") result = { review_token: window.mock.review_token, rows: structuredClone(window.mock.rows), empty_target: false, ...(window.mock.uncommitted && { uncommitted: window.mock.uncommitted }), ...(window.mock.unsynced && { unsynced: window.mock.unsynced }) };
  else if (step === "file") result = { oldText: "mine", newText: "theirs", mergedText: "both" };
  else if (step === "apply" && window.mock.applyError) {
    const failure = window.mock.applyError;
    window.mock.applyError = null;
    return Response.json(failure, { status: 409 });
  }
  else if (step === "disconnect") { window.mock.connected = false; result = status(); }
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
  tab = await browser("chromium", join(temporary, "chrome"), 27000 + Math.floor(Math.random() * 1000));
  await tab.resize(1100, 850);
  await tab.navigate(address);
  await until("desktop provider picker loaded", () => tab.evaluate("Boolean(document.querySelector('.sync-provider select'))"), 10000);

  const press = (selector) => tab.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('missing: ' + ${JSON.stringify(selector)}); for (const type of ['pointerdown', 'pointerup', 'click']) node.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, button: 0, isPrimary: true, pointerType: 'mouse' })); })()`);
  const click = (label, scope = "") => tab.evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(`${scope} button`.trim())})].find((item) => item.textContent.trim() === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!node) throw new Error('missing button: ' + ${JSON.stringify(label)}); node.click(); })()`);
  const panelText = (part) => tab.evaluate(`document.querySelector('.sync-target').innerText.includes(${JSON.stringify(part)})`);
  const calls = (step) => tab.evaluate(`window.calls.filter((call) => call.step === ${JSON.stringify(step)}).map((call) => call.body)`);
  const pull = () => tab.evaluate(`([...document.querySelectorAll('button')].find((item) => item.textContent.includes('Pull'))).click()`);

  // The desktop app starts on Git, with every target enabled and a field for the address.
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.sync-provider option')].map((option) => [option.textContent.trim(), option.disabled])"),
    [["Dropbox", false], ["Git", false], ["Local folder", false]]);
  assert.equal(await tab.evaluate("document.querySelector('.sync-provider select').value"), "branch");
  await until("branch provider selected", () => tab.evaluate("Boolean(document.querySelector('#branch-address'))"), 5000);
  assert.equal(await tab.evaluate("document.querySelector('label[for=branch-address]')?.textContent.trim()"), "Repository");
  await tab.evaluate(`window.mock.rows = [
    { path: 'incoming.md', kind: 'import', local: false, remote: true },
    { path: 'both.md', kind: 'combined', local: true, remote: true },
    { path: 'clash.md', kind: 'conflict', local: true, remote: true }
  ];`);

  // A bad address stays in the panel; a good one is sent with Enter alone.
  await tab.evaluate(`(() => { const field = document.querySelector('#branch-address'); field.value = 'notanaddress'; field.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#branch-address').form.requestSubmit(); })()`);
  await until("bad address refused", () => panelText("Use an https://"), 3000);
  assert.deepEqual(await calls("connect"), []);
  await tab.evaluate(`(() => { const field = document.querySelector('#branch-address'); field.value = 'https://example.com/team/paper.git'; field.dispatchEvent(new Event('input', { bubbles: true })); field.form.requestSubmit(); })()`);
  await until("repository connected and compared", async () => (await calls("connect")).length === 1 && (await calls("check")).length === 1, 5000);
  assert.deepEqual((await calls("connect"))[0], { project: `${address.replace(/\/$/, "")}/docs/paper`, url: "https://example.com/team/paper.git" });
  await until("branch review loaded", () => panelText("incoming.md"), 5000);
  assert.equal(await tab.evaluate("document.querySelector('.sync-target-name').textContent.trim()"), "team/paper (main)");

  // A combined file is listed for the pull and for the push, with its note.
  const note = "Combined";
  const sections = await tab.evaluate(`[...document.querySelectorAll('.change-section')].map((section) => [section.innerText.includes('both.md'), section.innerText.includes(${JSON.stringify(note)}), section.innerText.includes('incoming.md')])`);
  assert.deepEqual(sections, [[true, true, true], [true, true, false]]);
  await tab.evaluate(`document.querySelector('.change-section button[aria-label*="both.md"]').click()`);
  await until("combined file diff read", () => tab.evaluate("Boolean(window.openedFileResult)"), 3000);
  assert.deepEqual(await tab.evaluate("window.openedFileResult"), { old: "mine", new: "theirs" });

  // Pull sends the combined file with the others and leaves the conflict alone.
  await pull();
  await until("pull applied", async () => (await calls("apply")).length === 1, 5000);
  const pulled = (await calls("apply"))[0];
  assert.equal(pulled.direction, "toProject");
  assert.deepEqual([...pulled.paths].sort(), ["both.md", "incoming.md"]);
  assert.deepEqual(pulled.leave, ["clash.md"]);
  assert.deepEqual(pulled.reviewed_deletions, []);
  assert.equal(pulled.review_token, "review-1");

  // The panel compares after a pull, and once more when the pulled files reach
  // the editor. A conflict chosen for the branch's side then goes with the next pull.
  const pullReady = () => tab.evaluate("[...document.querySelectorAll('button')].some((item) => item.textContent.includes('Pull') && !item.disabled)");
  const pulledFilesArrive = async (revision) => {
    await until("compared after the pull", pullReady, 5000);
    const checked = (await calls("check")).length;
    await tab.evaluate(`window.component.$set({ revision: ${JSON.stringify(revision)} })`);
    await until("compared again for the pulled files", async () => (await calls("check")).length === checked + 1 && await pullReady(), 5000);
  };
  await pulledFilesArrive("r2");
  await tab.evaluate(`document.querySelector('[name="branch-conflict-file-clash.md"][value="remote"]').click()`);
  await pull();
  await until("conflict pull applied", async () => (await calls("apply")).length === 2, 5000);
  assert.deepEqual([...(await calls("apply"))[1].paths].sort(), ["both.md", "clash.md", "incoming.md"]);
  assert.deepEqual((await calls("apply"))[1].leave, []);

  // Someone pushed between the check and the push: the panel says so and checks again.
  await pulledFilesArrive("r3");
  const beforeRefusal = (await calls("check")).length;
  await tab.evaluate("window.mock.applyError = { error: 'The branch moved.', reason: 'changed' }");
  await pull();
  await until("a new check is asked for", async () => (await calls("apply")).length === 3 && (await calls("check")).length === beforeRefusal + 1, 5000);

  // An edit contacts nobody. Coming back to the panel checks once.
  await until("compared after the refusal", pullReady, 5000);
  const beforeEdit = (await calls("check")).length;
  await tab.evaluate("window.component.$set({ revision: 'r4' })");
  await until("out of date list announced", () => tab.evaluate("document.body.innerText.includes('Your latest edits are not in this list yet') && !document.querySelector('.sync-target .lp-text-warning')"), 3000);
  assert.equal((await calls("check")).length, beforeEdit);
  await tab.evaluate("document.querySelector('.sync-target').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))");
  await until("checked on coming back", async () => (await calls("check")).length === beforeEdit + 1 && await pullReady(), 5000);

  // The branch is chosen from the remote's list, and switching connects again with the same address.
  await until("panel idle", () => tab.evaluate("document.querySelector('.sync-target-trigger')?.disabled === false"), 5000);
  await press(".sync-target-trigger");
  await until("menu open", () => tab.evaluate("[...document.querySelectorAll('[role=menuitem]')].some((item) => item.textContent.includes('Switch branch'))"), 3000);
  await tab.evaluate(`(() => { const item = [...document.querySelectorAll('[role=menuitem]')].find((node) => node.textContent.includes('Switch branch')); for (const type of ['pointerdown', 'pointerup', 'click']) item.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, button: 0, isPrimary: true, pointerType: 'mouse' })); })()`);
  await until("branches listed", () => tab.evaluate("document.querySelectorAll('#branch-switch option').length === 2"), 3000);
  await tab.evaluate(`(() => { const select = document.querySelector('#branch-switch'); select.value = 'draft'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await click("Switch", "[role=dialog][data-state=open]");
  await until("branch switched", async () => (await calls("connect")).length === 2, 5000);
  const switched = (await calls("connect"))[1];
  assert.deepEqual(switched, { project: `${address.replace(/\/$/, "")}/docs/paper`, branch: "draft" });
  await until("switched branch named", () => tab.evaluate("document.querySelector('.sync-target-name')?.textContent.trim() === 'team/paper (draft)'"), 5000);

  // The ignore rules live in the repository, so the tab edits nothing.
  await tab.evaluate("document.getElementById('git-tab-ignore').click()");
  await until("ignore tab explains itself", () => tab.evaluate("document.body.innerText.includes('.librepaperignore file')"), 3000);
  assert.equal(await tab.evaluate("Boolean(document.querySelector('#sync-ignore-editor'))"), false);
  assert.equal((await calls("ignore/read")).length, 0);
  await tab.evaluate("document.getElementById('git-tab-sync').click()");

  // Disconnecting asks first, then the field for an address comes back.
  await until("panel idle again", () => tab.evaluate("document.querySelector('.sync-target-trigger')?.disabled === false"), 5000);
  await press(".sync-target-trigger");
  await until("menu open again", () => tab.evaluate("[...document.querySelectorAll('[role=menuitem]')].some((item) => item.textContent.includes('Disconnect repository'))"), 3000);
  await tab.evaluate(`(() => { const item = [...document.querySelectorAll('[role=menuitem]')].find((node) => node.textContent.includes('Disconnect repository')); for (const type of ['pointerdown', 'pointerup', 'click']) item.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, button: 0, isPrimary: true, pointerType: 'mouse' })); })()`);
  await until("disconnect asked", () => tab.evaluate("Boolean(document.querySelector('[role=dialog][data-state=open]'))"), 3000);
  await click("Disconnect", "[role=dialog][data-state=open]");
  await until("address field back", () => tab.evaluate("Boolean(document.querySelector('#branch-address'))"), 5000);
  assert.equal((await calls("disconnect")).length, 1);

  // A folder on this computer is chosen from the form, and named by its folder.
  await tab.evaluate("window.mock.rows = []; window.mock.uncommitted = ['draft.md'];");
  await click("Choose a folder on this computer…");
  await until("folder connected", async () => (await calls("connect")).length === 3 && (await calls("check")).length > 0, 5000);
  assert.deepEqual((await calls("connect"))[2], { project: `${address.replace(/\/$/, "")}/docs/paper`, folder: true });
  await until("folder named", () => tab.evaluate("document.querySelector('.sync-target-name')?.textContent.trim() === 'thesis (main)'"), 5000);

  // Uncommitted files are named above the comparison, even with nothing to move.
  const warned = () => tab.evaluate("[...document.querySelectorAll('.sync-target [role=status]')].some((node) => node.textContent.includes('uncommitted changes') && [...node.querySelectorAll('li')].some((item) => item.textContent.trim() === 'draft.md'))");
  await until("uncommitted files named", warned, 5000);

  // A file that cannot be synced is named with its reason, and offers no transfer.
  await tab.evaluate("window.mock.unsynced = [{ path: 'latin.tex', reason: 'notUtf8' }];");
  await click("Check for changes");
  await until("unsynced file named", () => panelText("latin.tex: not UTF-8 text"), 5000);
  assert.equal(await tab.evaluate("[...document.querySelectorAll('.change-section')].some((section) => section.innerText.includes('latin.tex'))"), false);

  // With a file to push, the warning stays and a refused push names its file.
  await tab.evaluate("window.mock.rows = [{ path: 'notes.md', kind: 'export', local: true, remote: false }];");
  await click("Check for changes");
  await until("file to push listed", () => panelText("notes.md"), 5000);
  assert.ok(await warned());
  await tab.evaluate(`window.mock.applyError = { error: 'x', reason: 'dirty', paths: ['draft.md'] }`);
  await tab.evaluate(`[...document.querySelectorAll('button')].find((item) => item.textContent.includes('Push 1 file')).click()`);
  await until("push refused", () => tab.evaluate("[...document.querySelectorAll('.sync-target .lp-text-error')].some((node) => node.textContent.includes('Commit your changes first') && [...node.querySelectorAll('li')].some((item) => item.textContent.trim() === 'draft.md'))"), 5000);
  assert.equal((await calls("apply")).at(-1).direction, "toTarget");

  // A dropped connection is not called a refusal.
  await tab.evaluate(`window.mock.applyError = { error: 'x', reason: 'network' }`);
  await tab.evaluate(`[...document.querySelectorAll('button')].find((item) => item.textContent.includes('Push 1 file')).click()`);
  await until("dropped connection explained", () => panelText("The connection to the repository failed."), 5000);
} finally {
  await tab?.close();
  server?.close();
  removeTemporary(temporary);
}
