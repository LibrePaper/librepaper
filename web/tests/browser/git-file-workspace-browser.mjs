// Browser check for the file view the Git panel opens from its Incoming and
// Outgoing lists: the bar and its labels, both texts in the read-only editor,
// the notes for a new, binary or too large file, a problem, and Close.
//
// The connection is a stand-in whose readFile answers what the scene sets.
// What is under test is GitFileWorkspace and the editor it hands the text to.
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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-git-file-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "browser");
const entry = join(temporary, "entry.js");

const source = `
import GitFileWorkspace from ${JSON.stringify(join(root, "web/src/components/reader/git/GitFileWorkspace.svelte"))};
import GitConflictWorkspace from ${JSON.stringify(join(root, "web/src/components/reader/git/GitConflictWorkspace.svelte"))};
import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};
import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};

// The scene holds the answer readFile gives and counts the closes.
window.scene = { answer: null, calls: [], closed: 0 };
const connection = {
  readFile: async (path, side) => { window.scene.calls.push([path, side]); return window.scene.answer; },
};
let component = null;
window.mountFile = async (answer, side) => {
  component?.$destroy();
  window.scene = { ...window.scene, answer, closed: 0 };
  component = createClassComponent({ component: GitFileWorkspace, target: document.getElementById("panel"), props: {
    file: {
      path: "paper.tex",
      says: side === "incoming" ? "paper.tex: what the project would receive" : "paper.tex: what the repository would receive",
      oldLabel: side === "incoming" ? "The project's version" : "The repository's version",
      newLabel: side === "incoming" ? "The repository's version" : "The project's version",
      valid: () => true,
      read: () => connection.readFile("paper.tex", side),
    },
    onclose: () => { window.scene.closed += 1; },
  } });
  await tick();
};
window.ready = true;
`;

const checks = `
const check = (condition, message) => { if (!condition) throw new Error(message); };
const flush = async () => { await tick(); await new Promise((resolve) => setTimeout(resolve, 60)); await tick(); };
const view = () => document.querySelector(".git-file-workspace");
const says = () => view()?.querySelector(".comparison-says")?.textContent.trim() ?? "";
const shown = (text) => view()?.innerText.replace(/\\s+/g, " ").includes(text) ?? false;
const editorText = () => [...document.querySelectorAll(".cm-content")].map((node) => node.textContent).join("\\n");
const closeButton = () => [...view().querySelectorAll("button")].find((node) => node.textContent.trim() === "Close");
// The view says Loading until the file is read and the comparison editor is
// loaded, which takes as long as the machine takes: wait for that, not a fixed time.
const loaded = async () => {
  for (let tries = 0; tries < 100 && (view()?.innerText ?? "").includes("Loading"); tries++) await flush();
};
const mount = async (answer, side = "outgoing") => { await window.mountFile(answer, side); await flush(); await loaded(); };

window.gitFileCheck = async () => {
  // An outgoing text file: the bar, both labels and both texts in the editor.
  await mount({ path: "paper.tex", side: "outgoing", old: "old line\\nshared\\n", new: "new line\\nshared\\n", binary: false, too_large: false });
  check(says() === "paper.tex: what the repository would receive", "outgoing bar: " + says());
  check(shown("The repository's version") && shown("The project's version"), "outgoing labels: " + view().innerText);
  check(editorText().includes("old line") && editorText().includes("new line"), "both texts in the editor: " + editorText());
  check(window.scene.calls.at(-1)[1] === "outgoing", "readFile asked for the side");

  // Multiple separated changes can be inspected without leaving the file.
  const unchanged = Array.from({ length: 16 }, (_, index) => "Shared content " + index).join("\\n");
  await mount({ old: "first old\\n" + unchanged + "\\nlast old", new: "first new\\n" + unchanged + "\\nlast new" });
  const previous = view().querySelector('button[aria-label="Previous change"]');
  const next = view().querySelector('button[aria-label="Next change"]');
  check(previous.disabled && !next.disabled && shown("Change 1 of 2"), "navigation starts at the first change");
  next.click(); await flush();
  check(next.disabled && !previous.disabled && shown("Change 2 of 2"), "next selects the last change");
  previous.click(); await flush();
  check(previous.disabled && shown("Change 1 of 2"), "previous returns to the first change");

  // An incoming file is named the other way round.
  await mount({ path: "paper.tex", side: "incoming", old: "a\\n", new: "b\\n", binary: false, too_large: false }, "incoming");
  check(says() === "paper.tex: what the project would receive", "incoming bar: " + says());
  check(shown("The project's version") && shown("The repository's version"), "incoming labels");

  // A new file: no old side, so the note says so and the editor still shows it.
  await mount({ path: "paper.tex", side: "outgoing", old: null, new: "fresh\\n", binary: false, too_large: false });
  check(shown("This file is new."), "new-file note: " + view().innerText);
  check(editorText().includes("fresh"), "new file text in the editor");

  // Binary and too large: their notes, and no editor.
  await mount({ path: "paper.tex", side: "outgoing", old: null, new: null, binary: true, too_large: false });
  check(shown("This file is not text, so its changes cannot be shown."), "binary note");
  check(!view().querySelector(".cm-content"), "no editor for a binary file");
  await mount({ path: "paper.tex", side: "outgoing", old: null, new: null, binary: false, too_large: true });
  check(shown("This file is too large to show."), "too large note");
  check(!view().querySelector(".cm-content"), "no editor for a large file");

  // A problem is shown as the error.
  await mount({ problem: "The repository could not be read." });
  check(view().querySelector('[role="alert"]')?.textContent.trim() === "The repository could not be read.", "problem text");
  check(!view().querySelector(".cm-content"), "no editor with a problem");

  // Close gives the editor area back through onclose.
  await mount({ path: "paper.tex", side: "outgoing", old: "x\\n", new: "y\\n", binary: false, too_large: false });
  closeButton().click();
  await flush();
  check(window.scene.closed === 1, "Close calls onclose");
  component.$destroy();
  const answers = {
    "paper.tex": { revision: "first", merged: "repository text" },
    "other.tex": { revision: "first", merged: "other file" },
  };
  const saved = [];
  const conflictConnection = {
    state: {},
    readConflict: async (path) => ({ path, ...answers[path] }),
    saveConflict: async (path, text, revision) => { saved.push([path, text, revision]); return true; },
  };
  const mountConflict = (connection = conflictConnection) => {
    component = createClassComponent({ component: GitConflictWorkspace, target: document.getElementById("panel"), props: {
      connection, path: "paper.tex", onclose: () => component.$destroy(),
    } });
  };
  const conflictEditor = () => EditorView.findFromDOM(document.querySelector(".git-conflict-host .cm-editor"));
  mountConflict();
  await flush();
  conflictEditor().dispatch({ changes: { from: 0, to: conflictEditor().state.doc.length, insert: "manual edit" } });
  component.$set({ path: "other.tex" });
  await flush();
  check(conflictEditor().state.doc.toString() === "other file", "draft does not cross files");
  component.$set({ path: "paper.tex" });
  await flush();
  check(conflictEditor().state.doc.toString() === "manual edit", "switching back restores the draft");
  document.querySelector(".git-conflict-header button").click();
  mountConflict({ ...conflictConnection });
  await flush();
  check(conflictEditor().state.doc.toString() === "repository text", "draft does not cross connections");
  component.$destroy();
  mountConflict();
  await flush();
  check(conflictEditor().state.doc.toString() === "manual edit", "reopening restores the draft");
  document.querySelector(".git-conflict-header button:last-child").click();
  await flush();
  check(JSON.stringify(saved) === JSON.stringify([["paper.tex", "manual edit", "first"]]), "save uses the restored draft");
  component.$destroy();
  mountConflict();
  await flush();
  check(conflictEditor().state.doc.toString() === "repository text", "successful save clears the draft");
  conflictEditor().dispatch({ changes: { from: 0, insert: "older draft" } });
  component.$destroy();
  answers["paper.tex"] = { revision: "second", merged: "changed revision" };
  mountConflict();
  await flush();
  check(conflictEditor().state.doc.toString() === "changed revision", "draft does not cross revisions");
  return true;
};
`;

writeFileSync(entry, `${source}${checks}`);
let server;
let tab;
try {
  await build({ configFile: false, root: join(root, "web"), resolve: { alias: loroAlias }, plugins: [svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "git-file-check.js", cssFileName: "style" } } });
  assertFreshDist("git-file-workspace-browser");
  // The built shell's stylesheet carries the theme every colour and step of
  // spacing the file view uses.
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
      + '<style>body{margin:0;background:var(--color-sidebar)}#panel{width:800px}</style></head>'
      + '<body><div id="panel"></div><script type="module" src="/git-file-check.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  tab = await browser("chromium", profile, 24000 + Math.floor(Math.random() * 1000));
  await tab.resize(900, 700);
  await tab.navigate(`http://127.0.0.1:${port}/`);
  await until("git file workspace component", () => tab.evaluate("Boolean(window.ready)"));
  assert.equal(await tab.evaluate("window.gitFileCheck()"), true);
  console.log("git file workspace: incoming and outgoing files, notes, problem, close, conflict drafts");
} finally {
  await tab?.close(); server?.close(); removeTemporary(temporary);
}
