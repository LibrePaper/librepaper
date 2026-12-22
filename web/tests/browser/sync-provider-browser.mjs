// Targets that register no UI of their own get the whole panel: one that recovers
// an interrupted transfer by itself, and one the panel retries.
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

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-sync-provider-browser-"));
const entry = join(temp, "entry.js");
const out = join(temp, "build");
let server, tab;
try {
  writeFileSync(entry, `
    import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
    import Panel from ${JSON.stringify(join(root, "web/src/components/reader/Git.svelte"))};
    import { providersWithUI } from ${JSON.stringify(join(root, "web/src/components/reader/sync-provider-ui.js"))};
    import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};

    window.calls = [];
    function createAdapter({ project }) {
      let connected = true;
      let pendingId = "interrupted-transfer";
      let done = false;
      let ignore = "draft/";
      let entries = [];
      return {
        recover: true,
        cancel: false,
        status: async () => ({ connected, pending_id: pendingId }),
        retry: (id) => {
          window.calls.push(["retry", id]);
          pendingId = "";
        },
        connect: () => {
          window.calls.push(["connect", project]);
          connected = true;
        },
        disconnect: () => { connected = false; },
        snapshot: () => ({
          revision: done ? "next" : "reviewed",
          rows: done ? [] : [
            { path: "remove.md", kind: "deletedLocal", remote: { hash: "a" } },
          ],
        }),
        read: (path, revision) => {
          window.calls.push(["read", path, revision]);
          return { old: null, new: "Remote text." };
        },
        apply: (plan) => {
          window.calls.push(["apply", plan.direction, plan.revision, [...plan.deletions]]);
          done = true;
          entries = [{ at: new Date().toISOString(), action: "to-repository", ok: true, summary: { files: 1 } }];
        },
        history: () => entries,
        readIgnore: () => ({ text: ignore, revision: "ignore-v1" }),
        saveIgnore: (text, revision) => {
          window.calls.push(["ignore", text, revision]);
          ignore = text;
          return { text, revision: "ignore-v2" };
        },
      };
    }
    // Sends one file, then stops at the next.
    function createStoppingAdapter() {
      let left = ["one.md", "two.md"];
      const send = (stop) => (_, { onProgress }) => {
        for (const path of [...left]) {
          if (stop && path === "two.md") throw Object.assign(new Error("offline"), { completed: 1, failedPath: path });
          left = left.filter((other) => other !== path);
          onProgress({ completed: 2 - left.length });
        }
      };
      return {
        snapshot: () => ({ revision: "left:" + left.join(), rows: left.map((path) => ({ path, kind: "export", local: { hash: path } })) }),
        apply: send(true),
        retry: (id, operation) => {
          window.calls.push(["resume", operation.plan.rows.map((row) => row.path)]);
          send(false)(id, operation);
        },
      };
    }
    const provider = { id: "test-target", name: "Test target", createAdapter };
    const stopping = { id: "stopping-target", name: "Stopping target", createAdapter: createStoppingAdapter };
    mount(Panel, { target: document.body, props: {
      open: true, slug: "paper", revision: "project-r1",
      web: { state: {}, refresh: async () => {} },
      providers: [...providersWithUI, provider, stopping],
      onfile: async (file) => { window.diff = await file.read(); },
    } });
  `);
  await build({
    configFile: false, root: join(root, "web"), resolve: { alias: loroAlias }, logLevel: "error",
    plugins: [svelte(), tailwindcss()],
    build: { outDir: out, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "check.js", cssFileName: "check" }, rollupOptions: { output: { codeSplitting: false } } },
  });
  server = createServer((request, response) => {
    if (request.url === "/check.js") {
      response.setHeader("content-type", "text/javascript");
      response.end(readFileSync(join(out, "check.js")));
    } else if (request.url === "/check.css") {
      response.setHeader("content-type", "text/css");
      response.end(readFileSync(join(out, "check.css")));
    } else {
      response.setHeader("content-type", "text/html");
      response.end('<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/check.css"></head><body><script type="module" src="/check.js"></script></body></html>');
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  tab = await browser("chromium", join(temp, "chrome"), 28000 + Math.floor(Math.random() * 1000));
  await tab.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("registered sync target appears", () => tab.evaluate("Boolean(document.querySelector('.sync-provider option[value=test-target]'))"), 10000);
  const click = (label, scope = "document") => tab.evaluate(`[...${scope}.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const selectTarget = (id) => tab.evaluate(`(() => { const select = document.querySelector('.sync-provider select'); select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const ready = (label) => tab.evaluate(`[...document.querySelectorAll('button')].some((item) => item.textContent.trim() === ${JSON.stringify(label)} && !item.disabled)`);
  await selectTarget("test-target");
  await until("restored provider recovery", () => ready("Retry"), 5000);
  assert.equal(await tab.evaluate("document.body.innerText.includes('An interrupted sync needs to finish')"), true);
  assert.equal(await tab.evaluate("window.calls.some(([command]) => command === 'connect')"), false);
  assert.equal(await tab.evaluate("document.body.innerText.includes('remove.md')"), false);
  await click("Retry");
  assert.deepEqual(await tab.evaluate("window.calls.find(([command]) => command === 'retry')"),
    ["retry", "interrupted-transfer"]);
  await until("default provider review", () => tab.evaluate("document.body.innerText.includes('remove.md')"), 5000);
  await until("default provider idle", () => ready("Disconnect"), 5000);
  await click("Disconnect");
  await until("default provider setup", () => tab.evaluate("[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Connect' && !button.disabled)"), 5000);
  await click("Connect");
  await until("default provider review after reconnect", () => tab.evaluate("document.body.innerText.includes('remove.md')"), 5000);
  assert.equal(await tab.evaluate("window.calls.some(([command]) => command === 'connect')"), true);
  await tab.evaluate("document.querySelector('button[aria-label*=remove]').click()");
  await until("default provider comparison", () => tab.evaluate("Boolean(window.diff)"), 5000);
  assert.deepEqual(await tab.evaluate("window.diff"), { old: null, new: "Remote text." });

  await click("Push 1 file to Test target");
  await until("default provider deletion confirmation", () => tab.evaluate("document.querySelector('[role=dialog][data-state=open]')?.innerText.includes('remove.md')"), 5000);
  assert.equal(await tab.evaluate("window.calls.some(([command]) => command === 'apply')"), false);
  await click("Push 1 file to Test target", "document.querySelector('[role=dialog][data-state=open]')");
  await until("default provider applied", () => tab.evaluate("document.body.innerText.includes('Everything is up to date.')"), 5000);
  assert.deepEqual(await tab.evaluate("window.calls.find(([command]) => command === 'apply')"),
    ["apply", "toTarget", "reviewed", ["remove.md"]]);

  await tab.evaluate("document.getElementById('git-tab-history').click()");
  await until("default provider history", () => tab.evaluate("document.getElementById('git-pane-history').innerText.includes('Pushed 1 file')"), 5000);
  await tab.evaluate("document.getElementById('git-tab-ignore').click()");
  await until("default provider ignore editor", () => tab.evaluate("document.querySelector('#sync-ignore-editor')?.value === 'draft/'"), 5000);
  await tab.evaluate(`const editor = document.querySelector('#sync-ignore-editor'); editor.value = '*.tmp'; editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await click("Save");
  await until("default provider ignore saved", () => tab.evaluate("window.calls.some(([command]) => command === 'ignore')"), 5000);
  assert.deepEqual(await tab.evaluate("window.calls.find(([command]) => command === 'ignore')"),
    ["ignore", "*.tmp", "ignore-v1"]);

  // A transfer that stops part way says where, beside what is left to move.
  await tab.evaluate("document.getElementById('git-tab-sync').click()");
  await selectTarget("stopping-target");
  await until("stopping target review", () => ready("Push 2 files to Stopping target"), 5000);
  await click("Push 2 files to Stopping target");
  await until("remaining file compared", () => ready("Push 1 file to Stopping target"), 5000);
  const stopped = await tab.evaluate("document.querySelector('.sync-target').innerText");
  assert.ok(stopped.includes("Sync failed."), stopped);
  assert.ok(stopped.includes("Sync stopped at two.md."), stopped);
  assert.equal(stopped.includes("one.md"), false, "the file already sent is not offered again");
  await click("Retry");
  await until("stopped transfer resumed", () => tab.evaluate("document.body.innerText.includes('Everything is up to date.')"), 5000);
  assert.deepEqual(await tab.evaluate("window.calls.find(([command]) => command === 'resume')"), ["resume", ["one.md", "two.md"]]);
  assert.equal(await tab.evaluate("document.querySelector('.sync-target').innerText.includes('Sync failed.')"), false);
} finally {
  await tab?.close();
  server?.close();
  removeTemporary(temp);
}
