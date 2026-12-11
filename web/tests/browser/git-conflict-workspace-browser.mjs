// Browser check for the conflict view the Git panel opens for a file git could
// not merge line by line: a file that is not text (a figure, a file too large,
// text that is not UTF-8) offers the whole-file choice, the problem is shown,
// each choice records its side, the labels follow who the incoming side is,
// the buttons wait while the connection is busy, and the choice leaves once the
// file is no longer in conflict.
//
// The connection is a stand-in whose readConflict answers null with a problem,
// and whose resolve records the choice. What is under test is
// GitConflictWorkspace and the labels and buttons it draws around them.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { assertFreshDist } from "../helpers/fresh-dist.mjs";
import { loroAlias } from "../helpers/loro.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-git-conflict-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "browser");
const entry = join(temporary, "entry.js");

const source = `
import GitConflictWorkspace from ${JSON.stringify(join(root, "web/src/components/reader/git/GitConflictWorkspace.svelte"))};
import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};

// The scene holds the calls made to the connection and the closes.
window.scene = { calls: [], closed: 0 };
let component = null;
window.mountConflict = async ({ side = "repository", conflicts = ["figure.png"], busy = "", answer = null, problem = "This file is not text." } = {}) => {
  component?.$destroy();
  window.scene = { calls: [], closed: 0 };
  const connection = {
    // A plain object the view does not watch, so the problem is there from the start.
    state: { busy, problem: answer ? "" : problem, status: { local: false, branch: "main", merging: { side, conflicts, ready: false, hunks: {} } } },
    readConflict: async (path) => { window.scene.calls.push(["readConflict", path]); return answer; },
    resolve: async (path, keep) => { window.scene.calls.push(["resolve", path, keep]); return true; },
    saveConflict: async () => true,
  };
  component = createClassComponent({ component: GitConflictWorkspace, target: document.getElementById("panel"), props: {
    connection, path: "figure.png", onclose: () => { window.scene.closed += 1; },
  } });
  await tick();
};
window.ready = true;
`;

const checks = `
const check = (condition, message) => { if (!condition) throw new Error(message); };
const flush = async () => { await tick(); await new Promise((resolve) => setTimeout(resolve, 60)); await tick(); };
const view = () => document.querySelector(".git-conflict-workspace");
const whole = () => document.querySelector(".git-conflict-whole");
const wholeButtons = () => [...(whole()?.querySelectorAll("button") ?? [])];
const labels = () => wholeButtons().map((node) => node.textContent.trim());
const shown = (text) => view()?.innerText.replace(/\\s+/g, " ").includes(text) ?? false;
const called = (entry) => window.scene.calls.some((call) => JSON.stringify(call) === JSON.stringify(entry));
// The file is read and the choice drawn a little after the mount: wait for it, not a fixed time.
const waitWhole = async () => {
  for (let tries = 0; tries < 100 && !whole(); tries++) await flush();
};
const press = async (node) => { check(node, "missing button"); node.click(); await flush(); };

window.conflictCheck = async () => {
  // A file that is not text: the problem, the sentence, and the two choices in order.
  await window.mountConflict();
  await waitWhole();
  check(shown("This file is not text."), "the problem is shown: " + (view()?.innerText ?? ""));
  check(shown("Choose which version of the whole file to keep."), "the whole-file sentence: " + (view()?.innerText ?? ""));
  check(whole() && wholeButtons().length === 2, "two whole-file choices: " + labels().join("|"));
  check(JSON.stringify(labels()) === JSON.stringify(["Use the project's", "Use the repository's"]), "repository side: the first choice is the project's: " + JSON.stringify(labels()));

  // Each choice records its side: the first keeps the current version, the second the incoming one.
  await press(wholeButtons()[0]);
  check(called(["resolve", "figure.png", "current"]), "the first choice keeps current: " + JSON.stringify(window.scene.calls));
  await press(wholeButtons()[1]);
  check(called(["resolve", "figure.png", "incoming"]), "the second choice keeps incoming: " + JSON.stringify(window.scene.calls));

  // When the project's versions were merged in, the labels swap places.
  await window.mountConflict({ side: "project" });
  await waitWhole();
  check(whole() && JSON.stringify(labels()) === JSON.stringify(["Use the repository's", "Use the project's"]), "project side: the labels swap: " + JSON.stringify(labels()));
  await press(wholeButtons()[0]);
  check(called(["resolve", "figure.png", "current"]), "project side: the first choice keeps current: " + JSON.stringify(window.scene.calls));

  // While the connection is busy, both choices are disabled.
  await window.mountConflict({ busy: "pull" });
  await waitWhole();
  check(whole() && wholeButtons().length === 2 && wholeButtons().every((node) => node.disabled), "busy: both choices are disabled: " + JSON.stringify(labels()));

  // Once the file is no longer in conflict, the choice leaves and the problem stays.
  await window.mountConflict({ conflicts: [] });
  for (let tries = 0; tries < 5; tries++) await flush();
  check(!whole(), "no whole-file choice once the file is no longer in conflict");
  check(shown("This file is not text."), "the problem is still shown once the file is no longer in conflict: " + (view()?.innerText ?? ""));
  return true;
};
`;

writeFileSync(entry, `${source}${checks}`);
let server;
let tab;
try {
  await build({ configFile: false, root: join(root, "web"), resolve: { alias: loroAlias }, plugins: [svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "git-conflict-check.js", cssFileName: "style" } } });
  assertFreshDist("git-conflict-workspace-browser");
  // The built shell's stylesheet carries the theme every colour and step of
  // spacing the conflict view uses.
  const built = join(root, "web/dist/assets");
  const theme = readdirSync(built)
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(built, name), "utf8"))
    .filter((text) => text.includes("--color-sidebar"))
    .join("\n");
  if (!theme) throw new Error("no built theme stylesheet: run `bun run build` in web/ first");
  server = createServer((request, response) => {
    if (request.url === "/theme.css") {
      response.setHeader("Content-Type", "text/css");
      return response.end(theme);
    }
    const file = join(output, request.url.slice(1));
    if (request.url !== "/" && existsSync(file)) {
      response.setHeader("Content-Type", request.url.endsWith(".css") ? "text/css" : "text/javascript");
      return response.end(readFileSync(file));
    }
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><html data-theme="librepaper"><head><meta charset="utf-8">'
      + '<link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/style.css">'
      + '<style>body{margin:0;background:var(--color-sidebar)}#panel{width:640px}</style></head>'
      + '<body><div id="panel"></div><script type="module" src="/git-conflict-check.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  tab = await browser("chromium", profile, 24000 + Math.floor(Math.random() * 1000));
  await tab.resize(900, 700);
  await tab.navigate(`http://127.0.0.1:${port}/`);
  await until("git conflict workspace component", () => tab.evaluate("Boolean(window.ready)"));
  assert.equal(await tab.evaluate("window.conflictCheck()"), true);
  console.log("git conflict workspace: a file that is not text is settled by keeping one side whole");
} finally {
  await tab?.close(); server?.close(); removeTemporary(temporary);
}
