// Real-server acceptance for the Git panel's part of the reader: the rail
// badge from the background check, a file's changes in the editor area, a push
// that stops at conflicts and opens them one after the other, and the commit
// followed by a separate review of the resulting changes.
//
// The desktop app is a stand-in: a small HTTP server that answers the
// `connections` routes as the local service does. The page is the real one,
// served by the real binary, so this is where the reader's own wiring is
// checked: what the component tests in tests/browser cannot see.
// Run with `npm run check:e2e`; requires the built binary, Chromium, and a
// disposable PostgreSQL connection in LIBREPAPER_TEST_POSTGRES_URL.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { deploymentBinary, startDeployment } from "../helpers/deployment.mjs";

const binary = process.argv[2] || deploymentBinary();
const deployment = await startDeployment({ label: "git_reader_browser", binary });
if (!deployment || deployment.unavailable) {
  throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}; build it first`);
}

// ---------------------------------------------------- the stand-in desktop app

const conflict = "Intro\n<<<<<<< HEAD\nthe repository's line\n=======\nthe project's line\n>>>>>>> refs/librepaper/main\nEnd\n";
const app = { branch: "main", merging: null, pushed: false, calls: [], savedConflictRevisions: [], resolvedConflictRevisions: [] };
const status = () => ({ connected: true, features: 3, signed_in: true, url: "https://github.com/you/paper.git", branch: app.branch, merging: app.merging, merge_review_token: app.merging ? "merge:" + app.merging.conflicts.join(",") : null, first_sync: false });
const quiet = { upstream: true, incoming: [], incoming_total: 0, outgoing: [], outgoing_total: 0, incoming_files: [], outgoing_files: [] };
const reviewToken = () => "review:" + app.branch + ":" + String(app.pushed);
const check = () => ({
  review_token: reviewToken(), status: status(), first_sync: null, branches: ["main", "dev"], origin: quiet,
  project: app.pushed ? { versions: [], versions_total: 0, files: [] }
    : { versions: [{ commit: "c1c1c1c1", short: "c1c1c1c", subject: "Reword intro", author: "Bob", when: new Date().toISOString() }], versions_total: 1, files: [{ path: "intro.md", change: "modified" }] },
  branch: app.pushed ? { files: [], message: "", author: "" } : { files: [{ path: "notes.md", change: "added" }], message: "Add notes", author: "Ann" },
});
const answers = {
  "GET connections": () => status(),
  "POST connections/check": () => check(),
  "POST connections/ignore/read": ({ project }) => {
    app.ignoreProject = project;
    return app.rules ?? { text: "build/", revision: "first" };
  },
  "POST connections/ignore/save": (body) => {
    app.savedRules = body;
    app.rules = { text: body.text, revision: "second" };
    return app.rules;
  },
  "POST connections/activity": () => ({ entries: [] }),
  "POST connections/file": async (body) => {
    app.fileReview = body.review_token;
    if (app.delayFile) await new Promise(resolve => { app.releaseFile = resolve; });
    return { path: body.path, side: body.side, old: "an old line\n", new: "a new line\n", binary: false, too_large: false };
  },
  "POST connections/branch": ({ branch }) => {
    app.branch = branch;
    return { status: status() };
  },
  // The first push stops at two conflicted files; the one after the merge is committed goes through.
  "POST connections/to-repository": (body) => {
    app.lastTransfer = body;
    if (app.pushed === null) {
      app.pushed = true;
      return { status: status(), merged: "up-to-date", pushed: "pushed", target: "branch", compare_url: null, steps: [] };
    }
    app.merging = { side: "project", conflicts: ["a.md", "b.md", "binary.bin"], ready: false, hunks: { "a.md": 1, "b.md": 1 } };
    return { stopped: "conflicts", status: status(), steps: [] };
  },
  "POST connections/conflict/read": (body) => ({ path: body.path, side: "project", base: "", current: "", incoming: "", merged: conflict, revision: `revision:${body.path}` }),
  "POST connections/conflict/save": (body) => {
    app.savedConflictRevisions.push(body.revision);
    const conflicts = app.merging.conflicts.filter((path) => path !== body.path);
    app.merging = { ...app.merging, conflicts, ready: conflicts.length === 0 };
    return status();
  },
  "POST connections/resolve": (body) => {
    app.resolvedConflictRevisions.push(body.revision);
    const conflicts = app.merging.conflicts.filter((path) => path !== body.path);
    app.merging = { ...app.merging, conflicts, ready: conflicts.length === 0 };
    return status();
  },
  "POST connections/commit": (body) => {
    app.committedToken = body.review_token;
    app.merging = null;
    app.pushed = null;
    return status();
  },
};
const local = createServer((request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "content-type, accept");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  if (request.method === "OPTIONS") { response.statusCode = 204; return response.end(); }
  const url = new URL(request.url, "http://127.0.0.1");
  const route = `${request.method} ${url.pathname.replace(/^\/librepaper\/local\//, "")}`;
  let raw = "";
  request.on("data", (chunk) => { raw += chunk; });
  request.on("end", async () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { /* a form body, which no route here reads */ }
    app.calls.push(route);
    const answer = answers[route];
    response.setHeader("Content-Type", "application/json");
    if (!answer) { response.statusCode = 404; return response.end(JSON.stringify({ error: "not found" })); }
    if (route === "POST connections/conflict/read" && body.path === "binary.bin") {
      response.statusCode = 400;
      return response.end(JSON.stringify({ reason: "binary", error: "This file is not text. Keep one side of it.", revision: "revision:binary.bin" }));
    }
    response.end(JSON.stringify(await answer(body)));
  });
});
await new Promise((resolve, reject) => { local.once("error", reject); local.listen(0, "127.0.0.1", resolve); });
const localBase = `http://127.0.0.1:${local.address().port}/`;
const called = (route) => app.calls.filter((one) => one === route).length;

// ------------------------------------------------------------------ the page

const profileRoot = mkdtempSync(join(tmpdir(), "librepaper-git-reader-browser-"));
const port = 31000 + Math.floor(Math.random() * 20000);
const cookie = deployment.cookie;
const browserBase = deployment.browserBase;
let page;

// The words on the page, the Git panel's alone, and a button by its words or its name.
const has = (words) => page.evaluate(`document.body.innerText.includes(${JSON.stringify(words)})`);
const click = async (what, find) => {
  const pressed = await page.evaluate(`(() => { const node = ${find}; if (!node || node.disabled) return false; node.click(); return true; })()`);
  assert.ok(pressed, `nothing to press for ${what}`);
};
const byWords = (words, where = "document") => `[...${where}.querySelectorAll("button")].find((node) => node.textContent.trim() === ${JSON.stringify(words)})`;
const errors = () => page.evaluate("JSON.stringify(window.__errors || [])");
const conflictOpen = (path) => page.evaluate(`Boolean(document.querySelector('.git-conflict-workspace .cm-content[aria-label="Merge conflicts in ${path}"]'))`);

async function settle(path) {
  await until(`the conflict in ${path}`, () => conflictOpen(path));
  await until(`the choices of ${path}`, () => page.evaluate(`Boolean(${byWords("Use the project's", 'document.querySelector(".git-conflict-workspace")')})`));
  await click(`Use the project's in ${path}`, byWords("Use the project's", 'document.querySelector(".git-conflict-workspace")'));
  await until(`Save for ${path}`, () => page.evaluate(`(() => { const node = ${byWords("Save", 'document.querySelector(".git-conflict-workspace")')}; return Boolean(node) && !node.disabled; })()`));
  await click(`Save in ${path}`, byWords("Save", 'document.querySelector(".git-conflict-workspace")'));
}

async function main() {
  page = await browser("chromium", join(profileRoot, "owner"), port);
  await page.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), browserBase);
  await page.resize(1400, 900);
  // The page's policy names the origins it may reach; the stand-in is not one of them.
  await page.command("Page.setBypassCSP", { enabled: true });
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__LIBREPAPER_DESKTOP__ = Object.freeze({ base: ${JSON.stringify(localBase)}, version: "test", protocol: Object.freeze({ oldest: 3, current: "3.7.0" }) });
    window.__errors = [];
    window.addEventListener("error", (event) => window.__errors.push(String(event.message)));
    window.addEventListener("unhandledrejection", (event) => window.__errors.push("rejection: " + String(event.reason?.message || event.reason)));
  ` });

  const document = await deployment.publish({ title: "Git reader acceptance", source_format: "markdown", source: "# Git reader acceptance\n\nA paragraph.\n" });
  await page.navigate(new URL(`/docs/${document.slug}`, browserBase).href);
  await until("editor", () => page.evaluate('!!document.querySelector(".cm-content")'));
  assert.equal(await errors(), "[]", "the reader loads without an error");

  // The background check runs with the panel closed, and the rail says what waits.
  await until("the background check", () => called("POST connections/check") > 0, 45000);
  await until("the rail's Git counts", () => page.evaluate('[...document.querySelectorAll(".rail-count.neutral")].map((node) => node.textContent.trim()).join(" ") === "↓1 ↑1"'));
  assert.ok(await page.evaluate('Boolean(document.querySelector(\'button[aria-label="Git: 1 to pull, 1 to push"]\'))'), "the Git icon names what waits");

  // The panel lists what would move each way.
  await click("the Git icon", 'document.querySelector(\'button[aria-label="Git: 1 to pull, 1 to push"]\')');
  await until("the Git panel", async () => (await has("Changed in Git")) && (await has("Changed in LibrePaper")));

  await click("Ignore", 'document.getElementById("git-tab-ignore")');
  await until("repository ignore rules", () => page.evaluate('document.querySelector("#sync-ignore-editor")?.value === "build/"'));
  const draft = "build/\ndraft.md";
  await page.evaluate(`(() => {
    const editor = document.querySelector("#sync-ignore-editor");
    editor.value = ${JSON.stringify(draft)};
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click("Save ignore rules", byWords("Save", 'document.getElementById("git-pane-ignore")'));
  await until("ignore rules saved", () => app.savedRules && page.evaluate('Boolean(document.querySelector("#sync-ignore-editor:enabled"))'));
  assert.ok(app.ignoreProject);
  assert.deepEqual(app.savedRules, { project: app.ignoreProject, text: draft, revision: "first" });
  await click("Sync", 'document.getElementById("git-tab-sync")');
  await until("refreshed Git comparison", async () => (await has("Changed in Git")) && (await has("Changed in LibrePaper")));

  // A file row shows that file's changes in the editor area.
  await click("the outgoing file", 'document.querySelector(\'button[aria-label="Show the changes to intro.md"]\')');
  await until("the file's changes", () => page.evaluate('(() => { const view = document.querySelector(".git-file-workspace"); return Boolean(view) && view.innerText.includes("intro.md: what the repository would receive") && [...view.querySelectorAll(".cm-content")].some((node) => node.textContent.includes("a new line")); })()'));
  assert.equal(called("POST connections/file"), 1, "the file was read once");
  assert.equal(app.fileReview, reviewToken());
  assert.equal(await page.evaluate(`(() => {
    const main = document.getElementById("main");
    const source = document.getElementById("reader-source");
    const panel = document.querySelector(".git-panel");
    const width = source.getBoundingClientRect().width;
    return main.classList.contains("no-preview") && panel.getBoundingClientRect().width > 0
      && width > 720 && Math.abs(source.querySelector(".git-file-workspace").getBoundingClientRect().width - width) < 2;
  })()`), true, "the comparison fills the main area beside the Sync sidebar");
  await click("Close on the file's changes", byWords("Close", 'document.querySelector(".git-file-workspace")'));
  await until("the file's changes to close", () => page.evaluate('!document.querySelector(".git-file-workspace")'));

  // A delayed answer for another branch cannot replace the current editor.
  app.delayFile = true;
  await click("the outgoing file", `document.querySelector('button[aria-label="Show the changes to intro.md"]')`);
  await until("the delayed file request", () => Boolean(app.releaseFile));
  await click("Switch branch", `document.querySelector('button[aria-label="Switch branch…"]')`);
  await page.evaluate(`(() => {
    const select = document.getElementById("git-switch-branch");
    select.value = "dev";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await click("Switch to dev", byWords("Switch", 'document.getElementById("git-switch-branch").closest("[role=dialog]")'));
  await until("the old comparison to close", () => page.evaluate('!document.querySelector(".git-file-workspace")'));
  app.delayFile = false;
  app.releaseFile();
  await until("the new branch comparison", () => page.evaluate('Boolean(document.querySelector("button.git-file-row:not(:disabled)"))'));
  assert.equal(await page.evaluate('Boolean(document.querySelector(".git-file-workspace"))'), false);

  // A push that stops at conflicts opens the first conflicted file by itself,
  // and saving it opens the next.
  await click("Push", byWords("Push 1 file to Git", 'document.getElementById("git-pane-sync")'));
  await settle("a.md");
  await settle("b.md");
  await until("the whole-file conflict", () => page.evaluate('Boolean(document.querySelector(".git-conflict-whole-file"))'));
  assert.equal(await page.evaluate('Boolean(document.querySelector(".git-conflict-workspace .cm-editor"))'), false, "a whole-file conflict has no editor");
  assert.equal(await page.evaluate('[...document.querySelectorAll(".git-conflict-workspace button")].some((node) => node.textContent.trim() === "Save")'), false, "a whole-file conflict has no Save button");
  await click("Use the project's whole file", byWords("Use the project's", 'document.querySelector(".git-conflict-workspace")'));
  await until("the whole-file conflict to settle", () => page.evaluate('!document.querySelector(".git-conflict-workspace")'));

  await until("Commit merge", () => page.evaluate(`(() => { const node = ${byWords("Commit merge")}; return Boolean(node) && !node.disabled; })()`));
  await click("Commit merge", byWords("Commit merge"));
  await until("review of the merged result", () => page.evaluate(`(() => {
    const push = ${byWords("Push 1 file to Git", 'document.getElementById("git-pane-sync")')};
    return Boolean(push && !push.disabled);
  })()`));
  assert.equal(called("POST connections/commit"), 1, "the merge was committed once");
  assert.equal(app.committedToken, "merge:");
  assert.equal(called("POST connections/to-repository"), 1, "committing leaves the transfer for review");
  await click("Push the reviewed merge", byWords("Push 1 file to Git", 'document.getElementById("git-pane-sync")'));
  await until("the push to finish", async () => called("POST connections/to-repository") === 2 && (await has("Up to date")));
  assert.equal(app.lastTransfer.review_token, "review:dev:null");
  assert.deepEqual(app.lastTransfer.reviewed_deletions, []);
  assert.deepEqual(app.savedConflictRevisions, ["revision:a.md", "revision:b.md"], "each save carries the revision returned for that file");
  assert.deepEqual(app.resolvedConflictRevisions, ["revision:binary.bin"], "the whole-file choice carries its revision");
  await until("the rail to clear", () => page.evaluate('document.querySelectorAll(".rail-count.neutral").length === 0'));
  assert.equal(await errors(), "[]", "nothing threw along the way");
  console.log("git reader: badge, file changes, conflicts one after the other, and review after the merge");
}

try {
  await main();
} catch (error) {
  const seen = page ? await errors().catch(() => "unavailable") : "no page";
  console.error(`page errors: ${seen}\nlocal calls: ${app.calls.join(", ")}`);
  throw error;
} finally {
  await page?.close();
  local.close();
  await deployment.stop();
  removeTemporary(profileRoot);
}
