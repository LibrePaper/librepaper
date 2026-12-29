import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromiumTargets, spawnChromium, removeTemporary, stopBrowserProcess } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-document-index-check-"));
const output = join(temporary, "build"), profile = join(temporary, "chrome"), entry = join(temporary, "entry.js");
const port = 37000 + Math.floor(Math.random() * 1000);
const imports = (path) => JSON.stringify(join(root, path));

const project = {
  "main.tex": "\\documentclass{article}\n\\begin{document}\n\\input{intro}\nSee \\ref{fig:a} and \\ref{fig:ab}.\n\\end{document}\n",
  "intro.tex": "\\section{Intro}\n\\begin{figure}\n\\caption{A plot}\\label{fig:a}\n\\end{figure}\n",
};

// The browser side. Written as a raw string so its backslashes reach the
// browser unchanged; it contains no backticks and no template substitutions.
const pageSource = String.raw`
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
window.indexReady = async () => { await tick(); return Boolean(document.body); };
const press = (view, init) => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
const readText = (session, id) => session.doc.getMap("files").get(id).toString();
// Puts the caret inside the name in a needle such as \ref{fig:a}.
const placeCaret = (view, needle, name) => {
  const at = view.state.doc.toString().indexOf(needle);
  if (at < 0) throw new Error("no " + needle + " in the document");
  view.focus();
  view.dispatch({ selection: { anchor: at + needle.indexOf(name) + 2 } });
};
// Presses F2 and renames the label at the caret to newName through the panel.
const renameThrough = async (view, newName) => {
  press(view, { key: "F2", code: "F2" });
  await pause(100);
  const input = document.querySelector(".cm-index-rename input");
  if (!input) return false;
  input.value = newName;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  // A synthetic keydown does not submit the form the way a real Enter does, so
  // submit it here when the Enter did nothing and the panel is still open.
  if (document.querySelector(".cm-index-rename")) input.form.requestSubmit();
  return true;
};

const scenarios = {
  definition: async ({ view, session, ids }) => {
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    press(view, { key: "F12", code: "F12" });
    await pause(200);
    return { doc: view.state.doc.toString(), head: view.state.selection.main.head, intro: readText(session, ids["intro.tex"]) };
  },
  diagnostics: async ({ view }) => {
    const collect = () => {
      const out = [];
      forEachDiagnostic(view.state, (d, from, to) => out.push({
        source: d.source,
        message: d.message,
        covered: view.state.doc.sliceString(from, to),
        actions: d.actions ? d.actions.length : 0,
      }));
      return out;
    };
    let found = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      await pause(50);
      found = collect();
      if (found.some((d) => d.source === "librepaper-index")) break;
    }
    return found;
  },
  references: async ({ view }) => {
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    press(view, { key: "F12", code: "F12", shiftKey: true });
    await pause(200);
    const panel = document.querySelector(".cm-index-references");
    return {
      panel: Boolean(panel),
      rows: panel ? panel.querySelectorAll("ul li button").length : 0,
      buttons: panel ? panel.querySelectorAll("button").length : 0,
    };
  },
  rename: async ({ view, session, ids }) => {
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    const opened = await renameThrough(view, "fig:plot");
    await pause(300);
    return { opened, main: view.state.doc.toString(), intro: readText(session, ids["intro.tex"]) };
  },
  "filtered-rename": async ({ view, session, ids }) => {
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    press(view, { key: "F12", code: "F12" });
    await pause(200);
    let filtered = false;
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.changeFilter.of((transaction) => {
      if (!transaction.isUserEvent("input.rename")) return true;
      filtered = true;
      return false;
    })) });
    placeCaret(view, "\\label{fig:a}", "fig:a");
    const opened = await renameThrough(view, "fig:plot");
    await pause(300);
    return {
      opened,
      filtered,
      visible: view.state.doc.toString(),
      main: readText(session, ids["main.tex"]),
      intro: readText(session, ids["intro.tex"]),
    };
  },
  "rename-after-typing": async ({ view, session, ids }) => {
    const at = view.state.doc.toString().indexOf("\nSee ") + 1;
    view.dispatch({ changes: { from: at, insert: "Hello. " }, annotations: Transaction.userEvent.of("input.type") });
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    const opened = await renameThrough(view, "fig:z");
    await pause(300);
    return { opened, main: view.state.doc.toString(), intro: readText(session, ids["intro.tex"]) };
  },
  "rename-after-peer-edit": async ({ view, session, ids }) => {
    placeCaret(view, "\\ref{fig:a}", "fig:a");
    press(view, { key: "F12", code: "F12" });
    await pause(200);
    view.dispatch({ changes: { from: 0, insert: "Hello.\n" }, annotations: Transaction.userEvent.of("input.type") });
    placeCaret(view, "\\label{fig:a}", "fig:a");
    press(view, { key: "F2", code: "F2" });
    const input = document.querySelector(".cm-index-rename input");
    if (!input || input.value !== "fig:a") throw new Error("rename panel did not open for fig:a");

    const baseline = session.doc.oplogVersion();
    const peer = session.doc.fork();
    const text = peer.getMap("files").get(ids["intro.tex"]);
    const at = text.toString().indexOf("\\label{fig:a}") + "\\label{fig:".length;
    text.delete(at, 1);
    text.insert(at, "b");
    peer.commit();
    session.doc.import(peer.export({ mode: "update", from: baseline }));

    for (let attempt = 0; attempt < 60 && !view.state.doc.toString().includes("\\label{fig:b}"); attempt++) {
      await pause(50);
    }
    const beforeSubmit = view.state.doc.toString();
    input.value = "fig:z";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
    await pause(300);
    return {
      beforeSubmit,
      visible: view.state.doc.toString(),
      intro: readText(session, ids["intro.tex"]),
      main: readText(session, ids["main.tex"]),
      invalid: document.querySelector(".cm-index-rename input")?.getAttribute("aria-invalid"),
    };
  },
  "marks-survive-a-compile": async ({ view, editor, lastChecks }) => {
    const marks = () => {
      const out = [];
      forEachDiagnostic(view.state, (d, from) => out.push({ source: d.source || "", message: d.message, from }));
      return out;
    };
    let waited = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      await pause(50);
      waited = marks();
      if (waited.some((mark) => mark.source === "librepaper-index")) break;
    }
    const before = view.state.doc.toString();
    const compileAt = before.indexOf("\\begin{document}");
    editor.setDiagnostics([]);
    await pause(100);
    const afterClear = marks();
    editor.setDiagnostics([{ severity: "error", message: "Undefined control sequence", file: "main.tex", line: 2, column: 1 }]);
    await pause(100);
    const afterCompile = marks();
    view.dispatch({ changes: { from: 0, insert: "x" }, annotations: Transaction.userEvent.of("input.type") });
    await pause(1500);
    const afterEdit = marks();
    editor.setDiagnostics([]);
    await pause(100);
    const afterFinal = marks();
    return {
      waited: waited.length,
      afterClear,
      afterCompile,
      afterEdit,
      afterFinal,
      compileAt,
      checks: lastChecks(),
    };
  },
};

window.indexRun = async (name) => {
  const scenario = scenarios[name];
  if (!scenario) throw new Error("no scenario " + name);
  const session = joinSession({ send: () => {}, mayEdit: true });
  let host = null, editor = null, lastChecks = [];
  try {
    const ids = {};
    for (const [path, body] of Object.entries(project)) ids[path] = session.addText(path, body);
    host = document.createElement("section");
    document.body.append(host);
    editor = createClassComponent({ component: Editor, target: host, props: { session, format: "latex", file: ids["main.tex"], entry: "main.tex", onchecks: (list) => { lastChecks = list; } } });
    await tick();
    let content = null;
    for (let attempt = 0; attempt < 100 && !content; attempt++) {
      content = host.querySelector(".cm-editor");
      if (!content) await pause(50);
    }
    if (!content) throw new Error("the editor did not mount");
    const view = EditorView.findFromDOM(content);
    await pause(600);
    return await scenario({ view, session, ids, editor, lastChecks: () => lastChecks });
  } finally {
    editor?.$destroy();
    host?.remove();
    session.leave();
  }
};
`;

writeFileSync(entry, [
  "import { tick } from " + imports("web/node_modules/svelte/src/index-client.js") + ";",
  "import { EditorView } from " + imports("web/node_modules/@codemirror/view/dist/index.js") + ";",
  "import { EditorState, StateEffect, Transaction } from " + imports("web/node_modules/@codemirror/state/dist/index.js") + ";",
  "import { forEachDiagnostic } from " + imports("web/node_modules/@codemirror/lint/dist/index.js") + ";",
  "import { createClassComponent } from " + imports("web/node_modules/svelte/src/legacy/legacy-client.js") + ";",
  "import { join as joinSession } from " + imports("web/src/lib/collab.js") + ";",
  "import Editor from " + imports("web/src/components/Editor.svelte") + ";",
  "globalThis.LIBREPAPER_MODULES = {};",
  "const project = " + JSON.stringify(project) + ";",
  pageSource,
].join("\n"));

const checks = {
  definition(result) {
    const intro = project["intro.tex"];
    assert.equal(result.doc, intro, "definition: the editor should show intro.tex");
    assert.equal(result.intro, intro, "definition: intro.tex in the session should be unchanged");
    assert.equal(result.head, intro.indexOf("\\label{fig:a}") + "\\label{".length, "definition: the caret should sit on fig:a in the label");
  },
  diagnostics(result) {
    const mine = result.filter((diagnostic) => diagnostic.source === "librepaper-index");
    assert.equal(mine.length, 1, "diagnostics: expected one librepaper-index diagnostic: " + JSON.stringify(result));
    assert.ok(mine[0].covered.includes("fig:ab"), "diagnostics: the range should cover fig:ab, got " + JSON.stringify(mine[0].covered));
    assert.ok(mine[0].actions >= 1, "diagnostics: expected at least one suggestion");
  },
  references(result) {
    assert.ok(result.panel, "references: the .cm-index-references panel did not open");
    assert.equal(result.rows, 2, "references: expected one button per location (the ref and the label): " + JSON.stringify(result));
  },
  "marks-survive-a-compile"(result) {
    const sources = (list) => list.map((mark) => mark.source).sort();
    const index = (list) => list.filter((mark) => mark.source === "librepaper-index");
    const compile = (list) => list.filter((mark) => mark.source === "");
    assert.ok(result.waited > 0 && index(result.afterClear).length === 1, "marks-survive-a-compile: the check's mark should be there before the compile: " + JSON.stringify(result));
    assert.deepEqual(sources(result.afterCompile), ["", "librepaper-index"], "marks-survive-a-compile: a compile should keep the check's mark");
    assert.deepEqual(sources(result.afterEdit), ["", "librepaper-index"], "marks-survive-a-compile: the check's run should keep the compile's mark");
    assert.equal(compile(result.afterEdit)[0].from, result.compileAt + 1, "marks-survive-a-compile: the compile's mark should move with the text");
    assert.deepEqual(sources(result.afterFinal), ["librepaper-index"], "marks-survive-a-compile: clearing the compile should leave only the check");
    const line = project["main.tex"].slice(0, project["main.tex"].indexOf("fig:ab")).split("\n").length;
    assert.equal(result.checks.length, 1, "marks-survive-a-compile: the open file should list one check: " + JSON.stringify(result.checks));
    assert.equal(result.checks[0].file, "main.tex", "marks-survive-a-compile: the check should name its file");
    assert.equal(result.checks[0].line, line, "marks-survive-a-compile: the check should name its line");
    assert.equal(result.checks[0].severity, "warning", "marks-survive-a-compile: the check should be a warning");
  },
  rename(result) {
    assert.equal(result.opened, true, "rename: the rename panel did not open");
    assert.ok(result.main.includes("\\ref{fig:plot}"), "rename: main.tex should reference fig:plot");
    assert.ok(!result.main.includes("\\ref{fig:a}"), "rename: main.tex should no longer reference fig:a");
    assert.ok(result.intro.includes("\\label{fig:plot}"), "rename: intro.tex should define fig:plot");
  },
  "filtered-rename"(result) {
    assert.equal(result.opened, true, "filtered-rename: the rename panel should open");
    assert.equal(result.filtered, true, "filtered-rename: the filter should refuse the active edit");
    assert.equal(result.visible, project["intro.tex"], "filtered-rename: the active editor should keep the label");
    assert.equal(result.intro, project["intro.tex"], "filtered-rename: the shared definition should stay intact");
    assert.equal(result.main, project["main.tex"], "filtered-rename: the offscreen reference should stay intact");
  },
  "rename-after-typing"(result) {
    assert.equal(result.opened, true, "rename-after-typing: the rename panel did not open");
    assert.ok(result.main.includes("Hello. See \\ref{fig:z}"), "rename-after-typing: expected a rename with fresh offsets, got " + JSON.stringify(result.main));
  },
  "rename-after-peer-edit"(result) {
    const intro = "Hello.\n" + project["intro.tex"].replace("\\label{fig:a}", "\\label{fig:b}");
    assert.equal(result.beforeSubmit, intro, "rename-after-peer-edit: the peer's label edit should be visible");
    assert.equal(result.invalid, "true", "rename-after-peer-edit: the panel should flag the stale target");
    assert.equal(result.visible, intro, "rename-after-peer-edit: keep the preceding typing and the peer's new label");
    assert.equal(result.intro, intro, "rename-after-peer-edit: keep the shared label text");
    assert.equal(result.main, project["main.tex"], "rename-after-peer-edit: keep the shared reference text");
  },
};

let server, browser, socket;
try {
  await build({ configFile: false, root: join(root, "web"), plugins: [svelte()], logLevel: "error", build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "document-index-check.js" } } });
  server = createServer((request, response) => {
    const file = join(output, request.url.slice(1));
    if (request.url !== "/" && existsSync(file)) { response.setHeader("Content-Type", "text/javascript"); response.end(readFileSync(file)); }
    else { response.setHeader("Content-Type", "text/html"); response.end("<body><script type=\"module\" src=\"/document-index-check.js\"></script></body>"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const httpPort = server.address().port;
  browser = spawnChromium(profile, port, ["--headless=new", "--no-sandbox", "--disable-gpu"]);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let info;
  for (let attempt = 0; attempt < 100; attempt++) { try { info = await chromiumTargets(profile, port); break; } catch { await wait(50); } }
  const page = info?.find((target) => target.type === "page");
  if (!page) throw new Error("Chromium did not expose a page target");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0; const pending = new Map();
  socket.addEventListener("message", (event) => { const message = JSON.parse(event.data); const resolve = pending.get(message.id); if (resolve) { pending.delete(message.id); resolve(message); } });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const message = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (message.result?.exceptionDetails) throw new Error(JSON.stringify(message.result.exceptionDetails)); return message.result.result.value; };
  await send("Page.navigate", { url: "http://127.0.0.1:" + httpPort + "/" });
  for (let attempt = 0; attempt < 100 && !(await evaluate("typeof indexRun === 'function' && indexReady()")); attempt++) await wait(50);

  for (const [name, check] of Object.entries(checks)) {
    check(await evaluate(`indexRun(${JSON.stringify(name)})`));
    console.log(`document-index-browser: ${name} ok`);
  }
} finally { socket?.close(); await stopBrowserProcess(browser); server?.close(); removeTemporary(temporary); }
