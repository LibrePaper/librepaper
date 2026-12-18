// A browser-level check of the blank lines and paragraph edges in the paper view of a
// LaTeX file, with real key and mouse input: typing at a joined line break, Enter and
// Backspace around a paragraph, the step keys across blank lines (default keys and
// Vim's j, k and }), and clicks beside the column.
//
// LaTeX compiles through LaTeXML, which loads from a hosted mirror, so this check
// needs LATEXML_MIRROR_URL: an https URL to the latex release directory of the
// hosted mirror (`<asset-mirror>latex/<id>/`). Without it the check prints a skip
// line and exits 0.
//
// The Editor is mounted with `paper` and `visual` on a .tex file, after the LaTeX
// base is pointed at the mirror.

import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { contentType, loroAlias } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { stopBrowserProcess, removeTemporary } from "../helpers/browser-driver.mjs";

const mirrorInput = process.env.LATEXML_MIRROR_URL;
if (!mirrorInput) {
  console.log("paper-space-browser: no LATEXML_MIRROR_URL; skipping (set it to the hosted LaTeXML mirror's latex release URL, <asset-mirror>latex/<id>/)");
  process.exit(0);
}
const mirrorUrl = mirrorInput.replace(/\/?$/, "/");
if (!/^https:\/\//i.test(mirrorUrl) && !/^http:\/\/127\.0\.0\.1[:/]/.test(mirrorUrl)) throw new Error("LATEXML_MIRROR_URL must use HTTPS");

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-space-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);

const sample = [
  "\\documentclass{article}",
  "\\begin{document}",
  "",
  "\\section{Intro}",
  "",
  "Alpha paragraph is hard wrapped at about seventy columns, as most",
  "LaTeX sources are, with several plain words in it and a \\textbf{few} more",
  "words so that it runs to several lines in the column.",
  "",
  "Beta short.",
  "",
  "",
  "",
  "",
  "Gamma after four blank lines.",
  "",
  "\\begin{equation}",
  "E = mc^2",
  "\\end{equation}",
  "",
  "\\begin{figure}",
  "\\centering",
  "\\caption{A standalone figure caption.}",
  "\\end{figure}",
  "",
  "Omega last.",
  "",
  "\\end{document}",
  "",
].join("\n");

// Runs in the page. It refers only to names the generated entry defines
// (view, tick), so its source is copied into the entry as it stands.
async function paperCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const editor = view.dom;
  const names = ["Alpha", "Beta", "Gamma", "Omega"];
  for (let attempt = 0; attempt < 300; attempt++) {
    if (names.every((name) => [...editor.querySelectorAll(".cm-lp-paper")].some((node) => node.textContent.includes(name)))) break;
    await wait(200);
  }
  await wait(1000);
  const original = view.state.doc.toString();
  window.view = view;
  window.original = original;
  window.reset = async () => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: original }, selection: { anchor: 0 } });
    view.focus();
    await wait(1200);
  };
  window.at = (text, offset = 0) => {
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + offset }, userEvent: "select.pointer" });
    view.focus();
  };
  window.state = () => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return { line: line.text, head, focus: view.hasFocus, doc: view.state.doc.toString() };
  };
  // The top and bottom of the element that shows a text, drawn or as source.
  window.box = (text) => {
    const node = [...editor.querySelectorAll(".cm-lp-paper, .cm-line")].find((candidate) => candidate.textContent.includes(text));
    const rect = node?.getBoundingClientRect();
    return rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom) } : null;
  };
  // The first Alpha row's centre, the row height and the row count of the drawn paragraph.
  window.alpha = () => {
    const p = [...editor.querySelectorAll(".cm-lp-paper")].find((node) => node.textContent.includes("Alpha"))?.querySelector("p");
    if (!p) return null;
    const rect = p.getBoundingClientRect();
    const height = parseFloat(getComputedStyle(p).lineHeight);
    return { top: rect.top, height, rows: Math.round(rect.height / height) };
  };
  // Where the caret is against the row at height `y`: on that row, and how far from the column's left edge or the row text's end.
  window.rowCaret = (y, side) => {
    const column = document.querySelector("#latex-host .cm-line").getBoundingClientRect();
    const { head, assoc } = view.state.selection.main;
    const caret = view.coordsAtPos(head, assoc || 1);
    const edge = view.posAndSideAtCoords({ x: side === "left" ? column.left + 1 : column.right - 1, y }, false);
    const row = view.coordsAtPos(edge.pos, edge.assoc);
    const target = side === "left" ? view.coordsAtPos(view.state.doc.toString().indexOf("Alpha")).left : row.left;
    return { sameRow: Math.abs((caret.top + caret.bottom) / 2 - (row.top + row.bottom) / 2) < 4, dx: Math.abs(caret.left - target) };
  };
  window.beside = (x) => document.elementFromPoint(x, 300) === view.scrollDOM;
  return true;
}

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import * as latex from ${JSON.stringify(join(root, "web/src/lib/latex.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const sample = ${JSON.stringify(sample)};`,
  `latex.at(${JSON.stringify(mirrorUrl)});`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `const host = document.createElement("main");`,
  `host.id = "latex-host";`,
  `host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";`,
  `document.body.append(host);`,
  `const session = joinSession({ send: () => {}, mayEdit: true });`,
  `const file = session.addText("paper.tex", sample);`,
  `createClassComponent({`,
  `  component: Editor,`,
  `  target: host,`,
  `  props: { session, format: "latex", file, visual: true, paper: true, keys: new URLSearchParams(location.search).get("keys") || "default" },`,
  `});`,
  `await tick();`,
  `const view = EditorView.findFromDOM(document.querySelector("#latex-host .cm-editor"));`,
  `view.dispatch({ selection: { anchor: view.state.doc.length } });`,
  `window.paperCheck = ${paperCheck.toString()};`,
  `window.paperCheckReady = true;`,
  "",
].join("\n");

writeFileSync(entry, pageSource);
let server;
let browser;
let socket;
const errors = [];
try {
  await build({
    configFile: false,
    root: join(root, "web"),
    define: { __KATEX__: JSON.stringify("/katex/") },
    resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte()],
    logLevel: "error",
    build: {
      outDir: output,
      emptyOutDir: true,
      lib: { entry, formats: ["es"], fileName: () => "paper-space-check.js", cssFileName: "paper-space-check" },
    },
  });

  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice("/katex/".length));
      if (file.startsWith(katexDist + sep) && existsSync(file)) {
        response.setHeader("Content-Type", file.endsWith(".woff2") ? "font/woff2" : contentType(file));
        response.end(readFileSync(file));
        return;
      }
      response.statusCode = 404;
      response.end();
      return;
    }
    const file = join(output, path.slice(1));
    if (path !== "/" && existsSync(file)) {
      response.setHeader("Content-Type", contentType(file));
      response.end(readFileSync(file));
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-space-check.css"><script type="module" src="/paper-space-check.js"></script></body>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local paper latex server did not start");

  browser = spawn(requireChromiumExecutable(), [
    "--headless=new",
    "--window-size=1280,2000",
    "--no-sandbox",
    "--disable-gpu",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "about:blank",
  ], { stdio: "ignore", detached: true });
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  let browserInfo;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      browserInfo = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json());
      break;
    } catch {
      await wait(100);
    }
  }
  const page = browserInfo?.find((target) => target.type === "page");
  if (!page) throw new Error("Chromium did not expose a page target");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      errors.push(details.exception?.description ?? details.text);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      errors.push(message.params.args.map((argument) => argument.value ?? argument.description ?? "").join(" "));
    }
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++sequence;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const message = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (message.result?.exceptionDetails) throw new Error(JSON.stringify(message.result.exceptionDetails));
    return message.result.result.value;
  };

  await send("Runtime.enable");
  const VK = { Enter: 13, Backspace: 8, ArrowUp: 38, ArrowDown: 40, Escape: 27 };
  const key = async (name) => {
    const shifted = name === "}";
    const text = name === "Enter" ? "\r" : name.length === 1 ? name : undefined;
    const params = { key: name, code: VK[name] ? name : /^\d$/.test(name) ? "Digit" + name : shifted ? "BracketRight" : "Key" + name.toUpperCase(), windowsVirtualKeyCode: VK[name] ?? (shifted ? 221 : name.toUpperCase().charCodeAt(0)), modifiers: shifted ? 8 : 0 };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...params });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    await wait(150);
  };
  const click = async (x, y, clickCount = 1) => {
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount });
    await wait(300);
  };
  const state = () => evaluate("state()");
  const box = (text) => evaluate(`box(${JSON.stringify(text)})`);
  const place = async (text, offset) => {
    await evaluate("reset()");
    await evaluate(`at(${JSON.stringify(text)}, ${offset})`);
    await wait(500);
  };

  for (const keys of ["default", "vim"]) {
    await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/?keys=${keys}` });
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      ready = await evaluate(`Boolean(window.paperCheckReady && location.search.includes("keys=${keys}") && document.querySelector('#latex-host .cm-editor'))`);
      if (!ready) await wait(100);
    }
    assert.equal(ready, true, "The Editor did not mount in Chromium");
    await evaluate("paperCheck()");
    const vim = keys === "vim";
    const normal = async () => { if (vim) await key("Escape"); };

    // Step keys cross four blank lines in one press, down and up.
    await place("Beta short.", 11);
    await normal();
    await key(vim ? "j" : "ArrowDown");
    assert.ok((await state()).line.startsWith("Gamma"), `${keys}: one down key did not reach Gamma`);
    await key(vim ? "k" : "ArrowUp");
    assert.ok((await state()).line.startsWith("Beta"), `${keys}: one up key did not reach Beta`);
    console.log(`paper-space-browser: ${keys}: one key crosses four blank lines both ways`);

    const structuredObjects = [
      "\\documentclass{article}",
      "\\usepackage{amsmath}",
      "\\begin{document}",
      "Before the structured objects.",
      "\\begin{table}",
      "\\centering",
      "\\caption{A standalone data table.}",
      "\\begin{tabular}{cc}",
      "Group & Estimate \\\\",
      "A & 1.2 \\\\",
      "\\end{tabular}",
      "\\end{table}",
      "\\begin{align}",
      "x &= y + z \\\\",
      "u &= v + w",
      "\\end{align}",
      "Short formula $a=b$ stays inline.",
      "After the structured objects.",
      "\\end{document}",
    ].join("\n");
    await evaluate(`(() => { const text = ${JSON.stringify(structuredObjects)}; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } }); })()`);
    await wait(3000);
    const tableAnchor = await evaluate(`(() => { const node = document.querySelector('[data-lp-object-kind="table"]'); if (!node) return null; node.scrollIntoView({block:"center"}); const table = node.querySelector(".ltx_table"); const caption = node.querySelector(".ltx_caption"); const rect = (caption ?? table ?? node).getBoundingClientRect(); return {x:Math.round(caption ? rect.left + rect.width / 2 : rect.left + 4), y:Math.round(rect.top + rect.height / 2), top: Math.round(node.getBoundingClientRect().top)}; })()`);
    assert.ok(tableAnchor, `${keys}: table did not render`);
    await normal();
    await click(tableAnchor.x, tableAnchor.y);
    await key(vim ? "j" : "ArrowDown");
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-lp-object-kind="table"] .ltx_table'))`),
      `${keys}: navigating from the table replaced its rendered content with source`);
    const tableAfterNavigation = await evaluate(`(() => document.querySelector('[data-lp-object-kind="table"]')?.getBoundingClientRect().top ?? null)()`);
    assert.ok(tableAfterNavigation !== null && Math.abs(tableAfterNavigation - tableAnchor.top) <= 2,
      `${keys}: navigating from the table shifted its page position`);
    await key("Enter");
    assert.equal(await evaluate(`Boolean(document.querySelector("textarea[data-lp-object-source]"))`), true,
      `${keys}: Enter after object navigation did not open the selected object's source`);
    await key("Escape");
    assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog"))`), false,
      `${keys}: Escape after object navigation did not close the source editor`);
    for (const [label, content, replacement] of [
      ["table", "A standalone data table.", "A revised data table."],
      ["multiline equation", "x = y + z", "x &= y + z"],
    ]) {
      const objectSelector = label === "table" ? '[data-lp-object-kind="table"]' : '[data-lp-object-kind="math"]';
      const anchor = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(objectSelector)}); if (!node) return null; node.scrollIntoView({block:"center"}); const target = node.querySelector(${JSON.stringify(label === "table" ? ".ltx_caption" : ".ltx_equation")}) ?? node.querySelector(${JSON.stringify(label === "table" ? ".ltx_table" : ".ltx_equation")}) ?? node; const rect = target.getBoundingClientRect(); return { x: Math.round(${label === "table" ? 'node.querySelector(".ltx_caption") ? rect.left + rect.width / 2 : rect.left + 4' : "rect.left + rect.width / 2"}), y: Math.round(rect.top + rect.height / 2), top: Math.round(node.getBoundingClientRect().top), after: [...document.querySelectorAll(".cm-lp-paper")].find(candidate => candidate.textContent.includes("After the structured objects."))?.getBoundingClientRect().top ?? null }; })()`);
      assert.ok(anchor, `${label} did not render as an object`);
      await click(anchor.x, anchor.y);
      const selected = await evaluate(`(() => document.querySelector(".cm-lp-paper-object-selected" + ${JSON.stringify(objectSelector)})?.outerHTML ?? null)()`);
      assert.ok(selected, `clicking the ${label} did not select its rendered object`);
      const afterSelect = await evaluate(`(() => [...document.querySelectorAll(".cm-lp-paper")].find(node => node.textContent.includes("After the structured objects."))?.getBoundingClientRect().top ?? null)()`);
      assert.ok(afterSelect !== null && Math.abs(afterSelect - anchor.after) <= 2, `selecting the ${label} shifted the following paragraph`);
      const edit = await evaluate(`(() => { const node = document.querySelector(".cm-lp-paper-object-selected" + ${JSON.stringify(objectSelector)}); const button = node?.querySelector(".cm-lp-figure-edit"); if (!button) return null; const rect = button.getBoundingClientRect(); return {x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2)}; })()`);
      assert.ok(edit, `the selected ${label} has no discoverable Edit control`);
      const sourceBefore = (await state()).doc;
      await click(edit.x, edit.y);
      assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor"))`), true,
        `Edit did not open the ${label} source`);
      const followingWhileOpen = await evaluate(`(() => [...document.querySelectorAll(".cm-lp-paper")].find(node => node.textContent.includes("After the structured objects."))?.getBoundingClientRect().top ?? null)()`);
      assert.ok(followingWhileOpen !== null && Math.abs(followingWhileOpen - anchor.after) <= 2, `opening the ${label} editor shifted the page`);
      await evaluate(`(() => { const editor = document.querySelector("textarea.cm-lp-figure-source-editor"); editor.value = editor.value.replace(${JSON.stringify(label === "table" ? content : replacement)}, ${JSON.stringify(label === "table" ? replacement : "x &= y - z")}); editor.dispatchEvent(new Event("input", {bubbles:true})); })()`);
      await evaluate(`document.querySelector("dialog.cm-lp-figure-source-dialog button[type=button]")?.click()`);
      await wait(150);
      assert.equal((await state()).doc, sourceBefore, `cancelling the ${label} editor changed the source`);
      assert.ok(await evaluate(`Boolean(document.querySelector(${JSON.stringify(objectSelector)}))`),
        `cancelling the ${label} editor did not preserve its rendering`);
    }
    const shortFormula = await evaluate(`(() => [...document.querySelectorAll(".cm-lp-paper")].find(node => node.textContent.includes("Short formula"))?.closest(".cm-lp-paper-object") ?? null)()`);
    assert.equal(shortFormula, null, "a short inline formula should remain part of its paragraph");
    const tableEdit = await evaluate(`(() => { const node = document.querySelector('[data-lp-object-kind="table"]'); if (!node) return null; const caption = node.querySelector(".ltx_caption"); const rect = (caption ?? node.querySelector(".ltx_table") ?? node).getBoundingClientRect(); return {x:Math.round(caption ? rect.left + rect.width / 2 : rect.left + 4), y:Math.round(rect.top + rect.height / 2)}; })()`);
    assert.ok(tableEdit, `${keys}: table disappeared before its save interaction`);
    await click(tableEdit.x, tableEdit.y);
    await key("Enter");
    assert.equal(await evaluate(`Boolean(document.querySelector("textarea[data-lp-object-source]"))`), true,
      `${keys}: Enter on the selected table did not open its source editor`);
    await evaluate(`(() => { const editor = document.querySelector("textarea[data-lp-object-source]"); editor.value = editor.value.replace("A standalone data table.", "Saved data table."); editor.dispatchEvent(new Event("input", {bubbles:true})); })()`);
    await evaluate(`document.querySelector("dialog.cm-lp-figure-source-dialog button[type=submit]")?.click()`);
    await wait(1000);
    assert.ok((await state()).doc.includes("Saved data table."), `${keys}: saving the table source did not update its caption`);
    assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some(node => node.textContent.includes("Saved data table.")))`),
      `${keys}: saving the table did not preserve rendered presentation`);
    const cellPoint = await evaluate(`(() => { const cell = [...document.querySelectorAll('[data-lp-object-kind="table"] td, [data-lp-object-kind="table"] th')].find(node => node.textContent.trim() === "1.2"); if (!cell) return null; const rect = cell.getBoundingClientRect(); return {x:Math.round(rect.left + rect.width / 2), y:Math.round(rect.top + rect.height / 2)}; })()`);
    assert.ok(cellPoint, `${keys}: table cell did not render`);
    const beforeCellEdit = (await state()).doc;
    await click(cellPoint.x, cellPoint.y);
    assert.equal(await evaluate(`Boolean(document.querySelector("input.cm-lp-table-cell-editor"))`), true,
      `${keys}: clicking a simple table cell did not start direct cell editing`);
    await send("Input.insertText", { text: "1.5" });
    await key("Enter");
    await wait(300);
    assert.equal((await state()).doc, beforeCellEdit.replace("1.2", "1.5"),
      `${keys}: cell editing changed source outside the selected cell`);
    await evaluate("reset()");

    const theoremSource = [
      "\\documentclass{article}",
      "\\usepackage{amsthm}",
      "\\newtheorem{theorem}{Theorem}",
      "\\newtheorem{keylemma}{Key Lemma}",
      "\\begin{document}",
      "Prose before the theorem.",
      "\\begin{theorem}",
      "Every even integer is divisible by two.",
      "\\end{theorem}",
      "Prose between theorem and proof.",
      "\\begin{keylemma}",
      "Every prime greater than two is odd.",
      "\\end{keylemma}",
      "Prose between lemma and proof.",
      "\\begin{proof}",
      "By definition, the integer is twice another integer.",
      "\\end{proof}",
      "Prose after the proof.",
      "\\end{document}",
    ].join("\n");
    await evaluate(`(() => { const text = ${JSON.stringify(theoremSource)}; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } }); })()`);
    await wait(3000);
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-lp-object-kind="theorem"]'))`), `${keys}: theorem was not rendered as a theorem object`);
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-lp-object-kind="proof"]'))`), `${keys}: proof was not rendered as a proof object`);
    for (const [kind, marker, source] of [
      ["theorem", "Every even integer", "\\begin{theorem}\nEvery even integer is divisible by two.\n\\end{theorem}"],
      ["theorem", "Every prime greater than two", "\\begin{keylemma}\nEvery prime greater than two is odd.\n\\end{keylemma}"],
      ["proof", "By definition", "\\begin{proof}\nBy definition, the integer is twice another integer.\n\\end{proof}"],
    ]) {
      const point = await evaluate(`(() => { const node = [...document.querySelectorAll('[data-lp-object-kind="${kind}"]')].find(candidate => candidate.textContent.includes(${JSON.stringify(marker)})); if (!node) return null; node.scrollIntoView({block:"center"}); const rect = node.getBoundingClientRect(); return {x:Math.round(rect.left + rect.width / 2), y:Math.round(rect.top + rect.height / 2)}; })()`);
      assert.ok(point, `${keys}: ${kind} object has no visible position`);
      await normal();
      await click(point.x, point.y);
      await key("Enter");
      const overlaySource = await evaluate(`document.querySelector("textarea[data-lp-object-source]")?.value ?? null`);
      assert.equal(overlaySource, source, `${keys}: ${kind} overlay did not show its exact LaTeX source`);
      await key("Escape");
    }
    for (const prose of ["Prose before the theorem.", "Prose between theorem and proof.", "Prose after the proof."]) {
      assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some(node => node.textContent.includes(${JSON.stringify(prose)})))`),
        `${keys}: surrounding prose "${prose}" was not rendered separately`);
    }
    await evaluate("reset()");
    console.log("paper-space-browser: tables, multiline equations, theorem and proof blocks open their exact source without replacing surrounding prose");

    if (vim) {
      // } lands on a separator line, which takes no height.
      await place("Beta short.", 11);
      await normal();
      const before = await box("Gamma");
      await key("}");
      const after = await box("Gamma");
      assert.ok(before && after && Math.abs(before.top - after.top) <= 2, `} moved the text below: ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
      console.log("paper-space-browser: vim: } onto a separator line does not move the text below");

      // A count makes as many visible steps: 2j and 2k land where two single presses land.
      for (const [start, offset, down] of [["Beta short.", 4, true], ["Omega last.", 4, false]]) {
        const step = down ? "j" : "k";
        await place(start, offset);
        await normal();
        await key(step);
        await key(step);
        const single = await state();
        await place(start, offset);
        await normal();
        await key("2");
        await key(step);
        // The goal column is kept in pixels, so the two may round to neighbouring characters.
        const counted = await state();
        assert.ok(counted.line === single.line && Math.abs(counted.head - single.head) <= 1, `2${step} did not land where two ${step} presses land: ${counted.head}, ${single.head}`);
      }
      console.log("paper-space-browser: vim: a count makes that many visible steps");

      // With no blank line around adjacent environments, Vim should traverse their
      // boundary locally and keep the farther section heading out of the motion.
      const adjacentMathAndFigure = [
        "\\documentclass{article}",
        "\\begin{document}",
        "\\section{Navigation heading}",
        ...Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1} before the display blocks.`),
        "\\begin{equation}",
        "x = y + z",
        "\\end{equation}",
        "\\begin{figure}",
        "\\caption{Adjacent figure.}",
        "\\end{figure}",
        "After the figure.",
        "\\end{document}",
      ].join("\n");
      await evaluate(`(() => { const text = ${JSON.stringify(adjacentMathAndFigure)}; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } }); })()`);
      await wait(3000);
      assert.ok(await evaluate('document.querySelectorAll(".cm-lp-paper").length >= 2'), "expected rendered blocks");
      await evaluate(String.raw`at("\\begin{figure}", 0)`);
      await normal();
      await key("k");
      assert.ok((await state()).line.startsWith("\\end{equation}"),
        `k from the figure begin did not land on the adjacent equation end: ${JSON.stringify(await state())}`);
      await key("j");
      assert.ok((await state()).line.startsWith("\\begin{figure}"),
        `j did not return to the figure begin after crossing adjacent environments: ${JSON.stringify(await state())}`);
      console.log("paper-space-browser: vim stays local across adjacent equation and figure environments");
      continue;
    }

    // Typed letters that are Vim prefixes do not swallow the next arrow key.
    await place("Gamma after four blank lines.", 29);
    for (const letter of ["c", "a", "t"]) await key(letter);
    await key("ArrowUp");
    assert.ok((await state()).line.startsWith("Beta"), `ArrowUp after typing "cat" went to "${(await state()).line}"`);
    console.log("paper-space-browser: ArrowUp after typed text goes to the paragraph above");

    // Clicking and editing a rendered heading keeps the paper geometry below it stable.
    await place("Beta short.", 4);
    const heading = await evaluate(`(() => {
      const block = [...document.querySelectorAll(".cm-lp-paper")].find((node) => node.textContent.includes("Intro"));
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const index = node.data.indexOf("Intro");
        if (index >= 0) {
          const range = document.createRange();
          range.setStart(node, index + 2);
          range.setEnd(node, index + 3);
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 4, y: r.top + r.height / 2 };
        }
      }
      return null;
    })()`);
    assert.ok(heading, "the rendered Intro heading has no clickable text");
    const gammaBeforeHeadingEdit = await box("Gamma");
    const introBeforeClick = await box("Intro");
    const renderedTitleSize = await evaluate(`parseFloat(getComputedStyle([...document.querySelectorAll(".cm-lp-paper")].find((node) => node.textContent.includes("Intro")).querySelector("h2")).fontSize)`);
    await click(heading.x, heading.y);
    const nativeHeading = await evaluate(`(() => {
      const line = [...document.querySelectorAll(".cm-line.cm-lp-paper-heading")].find((node) => node.textContent.includes("Intro"));
      const syntax = line?.querySelector(".cm-lp-paper-heading-delimiter");
      if (!line || !syntax) return null;
      const title = getComputedStyle(line);
      const marker = getComputedStyle(syntax);
      return {
        text: line.innerText,
        titleSize: parseFloat(title.fontSize),
        syntaxSize: parseFloat(marker.fontSize),
        syntaxColor: marker.color,
        lineColor: title.color,
        inline: marker.display === "inline",
      };
    })()`);
    assert.ok(nativeHeading?.text.includes("\\section{") && nativeHeading.text.includes("}"), "the native LaTeX command and braces are not visible inline");
    assert.ok(nativeHeading.inline, "the native LaTeX command is not inline with its title");
    assert.equal(nativeHeading.titleSize, renderedTitleSize, "activating the heading changed its title size");
    assert.ok(nativeHeading.syntaxSize < renderedTitleSize, "the LaTeX command is not smaller than the rendered heading title");
    assert.notEqual(nativeHeading.syntaxColor, nativeHeading.lineColor, "the LaTeX command is not muted");
    const introAfterClick = await box("Intro");
    assert.ok(introBeforeClick && introAfterClick && Math.abs(introBeforeClick.bottom - introAfterClick.bottom) <= 2,
      `clicking the heading changed its geometry: ${JSON.stringify(introBeforeClick)} to ${JSON.stringify(introAfterClick)}`);
    await key("X");
    await wait(1500);
    const gammaAfterHeadingEdit = await box("Gamma");
    assert.match((await state()).doc, /InXtro/,
      "clicking the rendered heading did not place an editable caret in its source");
    assert.ok(gammaBeforeHeadingEdit && gammaAfterHeadingEdit && Math.abs(gammaBeforeHeadingEdit.top - gammaAfterHeadingEdit.top) <= 2,
      `editing the heading moved the following text: ${JSON.stringify(gammaBeforeHeadingEdit)} to ${JSON.stringify(gammaAfterHeadingEdit)}`);
    // Replacing the command through ordinary keyboard input updates its outline level.
    await evaluate(`(() => { const start = view.state.doc.toString().indexOf("\\\\section{InXtro}"); view.dispatch({ selection: { anchor: start + 1, head: start + 8 } }); view.focus(); })()`);
    await send("Input.insertText", { text: "subsection" });
    await wait(1500);
    assert.match((await state()).doc, /\\subsection\{InXtro\}/, "editing the native command did not update the source");
    // LaTeXML can use h2 for both levels, with a different class for each.
    const activeSize = await evaluate(`getComputedStyle(document.querySelector(".cm-line.cm-lp-paper-heading")).fontSize`);
    assert.ok(parseFloat(activeSize) < renderedTitleSize, "the active subsection still has the section size");
    await evaluate("at('Beta', 2)");
    await wait(500);
    const renderedSize = await evaluate(`getComputedStyle(document.querySelector(".cm-lp-paper .ltx_title_subsection")).fontSize`);
    assert.equal(activeSize, renderedSize, "the subsection changed size when the caret left");
    console.log("paper-space-browser: native LaTeX heading syntax stays inline and editing its command changes the level");

    // Typing at the end of a hard-wrapped line keeps the words in order.
    await place("as most\n", 7);
    for (const letter of [" ", "n", "e", "w"]) await key(letter);
    assert.ok((await state()).doc.includes("as most new\nLaTeX sources"), "the words typed at the end of a wrapped line are not in order");
    console.log("paper-space-browser: typing at a joined line break keeps the words in order");

    // Enter, then a letter, makes a paragraph of its own without moving the text below.
    await place("Beta short.", 11);
    await key("Enter");
    const entered = await box("Gamma");
    await key("Z");
    await wait(1500);
    const settled = await box("Gamma");
    assert.ok(/Beta short\.\n\nZ\n\n/.test((await state()).doc), "Enter and Z at the end of a paragraph did not give a paragraph of its own");
    assert.ok(entered && settled && Math.abs(entered.top - settled.top) <= 2, `the text below moved after the letter: ${JSON.stringify(entered)} to ${JSON.stringify(settled)}`);
    console.log("paper-space-browser: Enter and a letter make a paragraph of its own and nothing below moves");

    // Enter then Backspace restores the text.
    await place("Beta short.", 11);
    await key("Enter");
    await key("Backspace");
    assert.equal((await state()).doc, await evaluate("original"), "Backspace after Enter did not restore the text");
    console.log("paper-space-browser: Backspace after Enter restores the text");

    // Backspace at the start of a paragraph after four blank lines joins it to the paragraph above.
    await place("Gamma", 0);
    await key("Backspace");
    assert.ok((await state()).doc.includes("Beta short.\nGamma after"), "Backspace at the start of Gamma did not merge it with Beta in one press");
    console.log("paper-space-browser: Backspace at a paragraph's start merges across blank lines");

    // Enter and a letter after the last paragraph, before \end{document}, give a paragraph of its own.
    await place("Omega last.", 11);
    await key("Enter");
    const endEntered = await box("\\end{document}");
    await key("Z");
    await wait(1500);
    const endSettled = await box("\\end{document}");
    assert.ok(/Omega last\.\n\nZ\n\n\\end\{document\}/.test((await state()).doc), "Enter and Z after the last paragraph did not give a paragraph of its own");
    assert.ok(endEntered && endSettled && Math.abs(endEntered.top - endSettled.top) <= 2, `\\end{document} moved after the letter: ${JSON.stringify(endEntered)} to ${JSON.stringify(endSettled)}`);
    await place("Omega last.", 11);
    await key("Enter");
    await key("Backspace");
    assert.equal((await state()).doc, await evaluate("original"), "Backspace after Enter at the last paragraph did not restore the text");
    console.log("paper-space-browser: Enter and a letter after the last paragraph make a paragraph of its own and Backspace undoes Enter");

    // A chapter file can end at its last paragraph, with no trailing newline.
    // Enter at that true EOF must still create an editable paragraph.
    await evaluate(`(() => { const text = "\\\\section{Chapter}\\n\\nChapter ends here."; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } }); })()`);
    await wait(1500);
    await key("Enter");
    await key("Z");
    await wait(1500);
    assert.match((await state()).doc, /Chapter ends here\.\n\nZ$/,
      "Enter at chapter EOF did not create a new paragraph at EOF");
    console.log("paper-space-browser: Enter at chapter EOF creates an editable paragraph");
    await evaluate("reset()");

    // A press beside a row of the wrapped paragraph puts the caret at that row's start (left) or end (right).
    // The second pair is in the content's own padding.
    const content = await evaluate("(() => { const r = view.contentDOM.getBoundingClientRect(); return { left: r.left, right: r.right }; })()");
    for (const [x, side, row] of [[80, "left", 1], [1200, "right", 0], [content.left + 3, "left", 1], [content.right - 5, "right", 0]]) {
      await place("Omega last.", 3);
      const alpha = await evaluate("alpha()");
      assert.ok(alpha && alpha.rows >= 2, "Alpha is not drawn on two rows or more");
      const y = Math.round(alpha.top + (row + 0.5) * alpha.height);
      await click(x, y);
      const caret = await evaluate(`rowCaret(${y}, ${JSON.stringify(side)})`);
      assert.ok(caret.sameRow && caret.dx <= 12, `a click ${side} of row ${row} did not land at its ${side === "left" ? "start" : "end"}: ${JSON.stringify(caret)}`);
    }
    console.log("paper-space-browser: clicks beside a row land at the row's start and end");

    // Presses beside the column keep the focus and put the caret in the paragraph at that height.
    for (const x of [80, 1200]) {
      await place("Omega last.", 3);
      assert.equal(await evaluate(`beside(${x})`), true, `x=${x} is not beside the column`);
      const beta = await box("Beta short.");
      await click(x, Math.round((beta.top + beta.bottom) / 2));
      const clicked = await state();
      assert.equal(clicked.focus, true, `a click at x=${x} dropped the focus`);
      assert.ok(clicked.line.startsWith("Beta"), `a click at x=${x} put the caret on "${clicked.line}"`);
    }
    console.log("paper-space-browser: clicks beside the column keep the focus and place the caret");

    const adjacentEnvironmentSource = [
      "\\documentclass{article}",
      "\\begin{document}",
      "Before paragraph.",
      "\\begin{quote}",
      "Quoted text.",
      "\\begin{itemize}",
      "\\item Nested item.",
      "\\end{itemize}",
      "\\end{quote}",
      "After paragraph.",
      "\\end{document}",
    ].join("\n");
    await evaluate(`(() => {
      const text = ${JSON.stringify(adjacentEnvironmentSource)};
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
    })()`);
    await wait(3000);
    const adjacentBlocks = await evaluate(`[...document.querySelectorAll(".cm-lp-paper")].map((node) => node.textContent)`);
    assert.ok(adjacentBlocks.some((text) => text.includes("Before paragraph.")), "prose before an environment was not rendered separately");
    assert.ok(adjacentBlocks.some((text) => text.includes("Quoted text.") && text.includes("Nested item.")), "a nested environment was not rendered inside its top-level environment");
    assert.ok(adjacentBlocks.some((text) => text.includes("After paragraph.")), "prose after an environment was not rendered separately");
    assert.ok(adjacentBlocks.every((text) => !text.includes("\\begin{quote}")), "the top-level environment was left as raw source");
    await evaluate('at("Before paragraph.", 7)');
    await send("Input.insertText", { text: "edited " });
    assert.ok((await state()).doc.includes("Before edited paragraph."));
    await wait(2000);
    const environmentAfterParagraphEdit = await evaluate(`[...document.querySelectorAll(".cm-lp-paper")].find((node) => node.textContent.includes("Quoted text."))?.textContent`);
    assert.ok(environmentAfterParagraphEdit?.includes("Nested item."), "editing adjacent prose replaced the rendered environment");
    await evaluate("reset()");
    console.log("paper-space-browser: environments stay separately rendered beside edited paragraphs without blank lines");



    const figurePoint = await evaluate(`(() => {
      const node = [...document.querySelectorAll(".cm-lp-paper")].find((candidate) => candidate.textContent.includes("A standalone figure caption."));
      node.scrollIntoView({ block: "center" });
      const r = node.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    const figure = await box("A standalone figure caption.");
    const omegaBeforeFigureClick = await box("Omega last.");
    assert.ok(figure && omegaBeforeFigureClick, "the rendered figure or following paragraph is missing");
    await click(figurePoint.x, figurePoint.y);
    await wait(1500);
    const omegaAfterFigureClick = await box("Omega last.");
    assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some((node) => node.textContent.includes("A standalone figure caption.")))`),
      "a single click replaced the rendered figure");
    assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper-figure-selected")].some((node) => node.textContent.includes("A standalone figure caption.")))`),
      "clicking the figure did not select its rendered block");
    assert.ok(omegaAfterFigureClick && Math.abs(omegaBeforeFigureClick.top - omegaAfterFigureClick.top) <= 2,
      `clicking the figure moved following text: ${JSON.stringify(omegaBeforeFigureClick)} to ${JSON.stringify(omegaAfterFigureClick)}`);
    const figureEditButton = await evaluate(`(() => {
      const figure = [...document.querySelectorAll(".cm-lp-paper-figure-selected")].find((node) => node.textContent.includes("A standalone figure caption."));
      const button = figure?.querySelector(".cm-lp-figure-edit");
      if (!button) return null;
      const r = button.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: button.getAttribute("aria-label") || button.textContent };
    })()`);
    assert.ok(figureEditButton && figureEditButton.label.trim(), "the selected figure does not show a labeled edit button");
    const documentBeforeFigureEdit = (await state()).doc;
    await click(figureEditButton.x, figureEditButton.y);
    assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor"))`), true,
      "clicking the visible figure edit button did not open its source editor");
    const unbrokenFigureSource = "x".repeat(2000);
    await evaluate(`(() => {
      const editor = document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor");
      editor.value = "x".repeat(2000);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const figureEditorLayout = await evaluate(`(() => {
      const editor = document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor");
      return { scrollWidth: editor.scrollWidth, clientWidth: editor.clientWidth, value: editor.value };
    })()`);
    assert.ok(figureEditorLayout.scrollWidth <= figureEditorLayout.clientWidth + 1,
      `an unbroken figure source overflowed the editor: ${JSON.stringify(figureEditorLayout)}`);
    assert.equal(figureEditorLayout.value, unbrokenFigureSource, "the figure source editor altered unbroken content");
    await evaluate(`document.querySelector("dialog.cm-lp-figure-source-dialog button[type=button]")?.click()`);
    await wait(150);
    assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog"))`), false,
      "Cancel did not close the figure source editor");
    assert.equal((await state()).doc, documentBeforeFigureEdit, "cancelling the figure editor changed the source");
    const omegaAfterFigureCancel = await box("Omega last.");
    assert.ok(omegaAfterFigureCancel && Math.abs(omegaBeforeFigureClick.top - omegaAfterFigureCancel.top) <= 2,
      `cancelling the figure editor moved following text: ${JSON.stringify(omegaBeforeFigureClick)} to ${JSON.stringify(omegaAfterFigureCancel)}`);
    assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some((node) => node.textContent.includes("A standalone figure caption.")))`),
      "cancelling the figure editor did not preserve the rendered figure");
    await click(figurePoint.x, figurePoint.y, 2);
    const figureEditorOpen = await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor"))`);
    assert.equal(figureEditorOpen, true, "double-clicking the figure did not open its source editor");
    await key("Escape");
    assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog"))`), false,
      "Escape did not close the figure source editor");
    await click(figurePoint.x, figurePoint.y);
    await key("Enter");
    assert.equal(await evaluate(`Boolean(document.querySelector("dialog.cm-lp-figure-source-dialog textarea.cm-lp-figure-source-editor"))`), true,
      "Enter on the selected figure did not open its source editor");
    await evaluate(`(() => { const editor = document.querySelector("textarea.cm-lp-figure-source-editor"); editor.value = editor.value.replace("A standalone figure caption.", "Saved figure caption."); editor.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await evaluate(`document.querySelector("dialog.cm-lp-figure-source-dialog button[type=submit]")?.click()`);
    await wait(1500);
    assert.ok((await state()).doc.includes("Saved figure caption."), "saving the figure source did not update its caption");
    console.log("paper-space-browser: figure clicks preserve rendering, double-click edits source, and Enter plus Save updates the caption");
  }

  assert.equal(errors.length, 0, ["Browser errors or exceptions during the paper space check:", ...errors].join("\n"));
  console.log("paper-space-browser: no browser errors or exceptions");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
