// A browser-level budget for typing in the paper visual mode. For Markdown,
// Quarto, Org and Typst (and LaTeX when LATEXML_MIRROR_URL is set) it mounts the
// Editor in paper mode on a document of about 1500 lines, puts the caret at the
// end of a plain paragraph it adds near the middle, types 150 characters, and
// measures the main-thread work each keystroke costs.
//
// Documents: docs/examples/tutorial-<format>/librepaper.<ext>, read from disk.
// The preamble or front matter is kept once and the body that follows it is
// repeated until the document reaches the size. Include and bibliography lines
// are dropped from the repeated body (they would point at files that are not in
// the session). Labels may repeat; that does not matter here.
//
// Measuring, per keystroke (CDP Input.insertText, one character, so the real
// input path runs): the work is the input task, from a capturing beforeinput
// listener to a message posted from it (which runs once the task and its
// microtasks end), plus the next frame, from its first requestAnimationFrame
// callback to a message posted there (which runs after the frame's other
// callbacks, style, layout and paint). Wall-clock latency to a frame is not used:
// it is frame-quantized (16-33 ms at 60 Hz whatever the work). An
// EditorView.updateListener counts the document-changing updates, so a keystroke
// that never reached the document is reported instead of timed. The first 10
// keystrokes are warm-up and are discarded.
//
// Budgets, in milliseconds, overridable by environment: BUDGET_P50 (default 25)
// and BUDGET_P95 (default 40). GitHub's runners (CI set) are about 1.8 times
// slower than a development machine, so there the defaults are 50 and 80. The table is printed first and the assertion
// comes last, so one run shows every format.
//
// Org, Typst and Quarto use their real wasm (web/wasm, or LIBREPAPER_ORG_WASM,
// LIBREPAPER_MARKDOWN_WASM, LIBREPAPER_TYPST_WASM, LIBREPAPER_TYPST_SYNTAX_WASM).
// LaTeX compiles through LaTeXML from a hosted mirror: LATEXML_MIRROR_URL is an
// https URL (or a loopback http URL) to the latex release directory of the
// mirror (`<asset-mirror>latex/<id>/`). Without it LaTeX is skipped.

import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { contentType, loroAlias } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { stopBrowserProcess, removeTemporary } from "../helpers/browser-driver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-typing-budget-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);

const ON_CI = Boolean(process.env.CI);
const BUDGET_P50 = Number(process.env.BUDGET_P50 || (ON_CI ? 50 : 25));
const BUDGET_P95 = Number(process.env.BUDGET_P95 || (ON_CI ? 80 : 40));
const TARGET_LINES = 1500;
const KEYSTROKES = 150;
const WARMUP = 10;

// LaTeXML mirror, as in paper-overlays-formats-browser.mjs.
const mirrorInput = process.env.LATEXML_MIRROR_URL;
let mirrorUrl = "";
if (!mirrorInput) {
  console.log("paper-typing-budget: no LATEXML_MIRROR_URL; skipping LaTeX (set it to the hosted LaTeXML mirror's latex release URL, <asset-mirror>latex/<id>/)");
} else {
  mirrorUrl = mirrorInput.replace(/\/?$/, "/");
  if (!/^https:\/\//i.test(mirrorUrl) && !/^http:\/\/127\.0\.0\.1[:/]/.test(mirrorUrl)) throw new Error("LATEXML_MIRROR_URL must use HTTPS");
}

// The wasm modules, keyed by the name the app asks for.
const wasmFiles = {
  markdown: process.env.LIBREPAPER_MARKDOWN_WASM || join(root, "web/wasm/markdown.wasm"),
  org: process.env.LIBREPAPER_ORG_WASM || join(root, "web/wasm/org.wasm"),
  typst: process.env.LIBREPAPER_TYPST_WASM || join(root, "web/wasm/typst.wasm"),
  "typst-syntax": process.env.LIBREPAPER_TYPST_SYNTAX_WASM || join(root, "web/wasm/typst-syntax.wasm"),
};
const wasmBytes = {};
const modules = {};
for (const [name, file] of Object.entries(wasmFiles)) {
  if (!existsSync(file)) continue;
  const bytes = readFileSync(file);
  const digest = createHash("sha256").update(bytes).digest("hex");
  wasmBytes[`/wasm/${digest}/${name}.wasm`] = bytes;
  modules[name] = `/wasm/${digest}/${name}.wasm`;
}

// Lines that pull in other files; dropped from the repeated body.
const referencing = /^\s*(#include\b|#bibliography\b|\{\{<\s*include\b|\\input\b|\\include\b|\\bibliography\b|\\printbibliography\b|\\maketitle\b|#\+include\b)/i;

// Splits an example into a header (kept once), a body (repeated) and a footer
// (kept once, at the end).
function splitExample(format, text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  if (format === "markdown" || format === "quarto") {
    let end = 0;
    if (lines[0] === "---") {
      end = lines.indexOf("---", 1) + 1;
    }
    return { header: lines.slice(0, end), body: lines.slice(end), footer: [] };
  }
  if (format === "org") {
    let end = 0;
    while (end < lines.length && /^#\+/.test(lines[end])) end++;
    return { header: lines.slice(0, end), body: lines.slice(end), footer: [] };
  }
  if (format === "typst") {
    // The title line stays once; the rest repeats.
    return { header: lines.slice(0, 1), body: lines.slice(1), footer: [] };
  }
  // latex
  const begin = lines.findIndex((line) => line.includes("\\begin{document}"));
  const finish = lines.findLastIndex((line) => line.includes("\\end{document}"));
  assert.ok(begin >= 0 && finish > begin, "the LaTeX example has no document body");
  return { header: lines.slice(0, begin + 1), body: lines.slice(begin + 1, finish), footer: lines.slice(finish) };
}

// A line of plain words (one sentence, no markup) is where the typing goes.
const plainLine = /^[A-Z][A-Za-z]*(?: [A-Za-z,]+){8,}\.$/;

function buildDocument(format, file) {
  const { header, body: rawBody, footer } = splitExample(format, readFileSync(join(root, "docs/examples", `tutorial-${format}`, file), "utf8"));
  const body = rawBody.filter((line) => !referencing.test(line));
  assert.ok(body.some((line) => line.trim()), `${format}: the example body is empty`);
  const lines = [...header];
  while (lines.length + footer.length < TARGET_LINES) lines.push(...body, "");
  lines.push(...footer);
  // The caret paragraph: a plain one of our own, after the blank line closest
  // to the middle of the document (the examples hold no markup-free line).
  const middle = Math.floor(lines.length / 2);
  let blank = -1;
  for (let index = header.length; index < lines.length - footer.length; index++) {
    if (lines[index].trim() !== "" || lines[index + 1]?.trim() === "") continue;
    if (blank < 0 || Math.abs(index - middle) < Math.abs(blank - middle)) blank = index;
  }
  assert.ok(blank >= 0, `${format}: no paragraph break to type at`);
  lines.splice(blank + 1, 0, "Typing lands at the end of this plain paragraph of ordinary words.", "");
  const best = blank + 1;
  assert.ok(plainLine.test(lines[best]));
  let caret = 0;
  for (let index = 0; index <= best; index++) caret += lines[index].length + (index < best ? 1 : 0);
  return { source: lines.join("\n"), lineCount: lines.length, caret, target: lines[best] };
}

// The 150 characters: lowercase words separated by spaces, starting with a space
// to follow the sentence's full stop, with a space-separated word at least every
// 30 characters and never a newline.
function typedText() {
  const words = ["steady", "quick", "margin", "paper", "slowly", "typing", "budget", "frame", "caret", "block"];
  let text = " ";
  for (let index = 0; text.length < KEYSTROKES; index++) text += words[index % words.length] + " ";
  return text.slice(0, KEYSTROKES);
}

const specs = {
  markdown: { format: "markdown", path: "paper.md", file: "librepaper.md" },
  quarto: { format: "quarto", path: "paper.qmd", file: "librepaper.qmd" },
  org: { format: "org", path: "paper.org", file: "librepaper.org" },
  typst: { format: "typst", path: "paper.typ", file: "librepaper.typ" },
  latex: { format: "latex", path: "paper.tex", file: "librepaper.tex" },
};
for (const spec of Object.values(specs)) Object.assign(spec, buildDocument(spec.format, spec.file));
const text = typedText();

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { StateEffect } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/state/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import * as latex from ${JSON.stringify(join(root, "web/src/lib/latex.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const specs = ${JSON.stringify(specs)};`,
  `const spec = specs[new URLSearchParams(location.search).get("format")];`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(modules)};`,
  `if (spec.format === "latex") latex.at(${JSON.stringify(mirrorUrl)});`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `window.docUpdates = 0;`,
  `const host = document.createElement("main");`,
  `host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";`,
  `document.body.append(host);`,
  `const session = joinSession({ send: () => {}, mayEdit: true });`,
  `const file = session.addText(spec.path, spec.source);`,
  `createClassComponent({`,
  `  component: Editor,`,
  `  target: host,`,
  `  props: { session, format: spec.format, file, visual: true, paper: true },`,
  `});`,
  `await tick();`,
  `const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));`,
  `view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((update) => { if (update.docChanged) window.docUpdates++; })) });`,
  `window.paperCount = () => document.querySelectorAll(".cm-editor .cm-lp-paper").length;`,
  `window.placeCaret = () => {`,
  `  view.focus();`,
  `  view.dispatch({ selection: { anchor: spec.caret }, scrollIntoView: true });`,
  `  return view.state.doc.length;`,
  `};`,
  // Main-thread work per keystroke: the input task (from beforeinput to a
  // message posted from it, which runs once the task and its microtasks end)
  // plus the next frame (from its first rAF callback to a message posted there,
  // which runs after the frame's other callbacks, style, layout and paint).
  `window.inputCost = 0;`,
  `const settle = (start, done) => { const channel = new MessageChannel(); channel.port1.onmessage = () => done(performance.now() - start); channel.port2.postMessage(0); };`,
  `document.addEventListener("beforeinput", () => settle(performance.now(), (ms) => { window.inputCost = ms; }), true);`,
  `window.frameCost = () => new Promise((resolve) => requestAnimationFrame(() => settle(performance.now(), resolve)));`,
  `window.docHas = (fragment) => view.state.doc.toString().includes(fragment);`,
  `window.typingCheckReady = true;`,
  "",
].join("\n");

const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
};
const fixed = (value) => (value === undefined ? "-" : value.toFixed(1));

writeFileSync(entry, pageSource);
let server;
let browser;
let socket;
let errors = [];
const results = {};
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
      lib: { entry, formats: ["es"], fileName: () => "paper-typing-budget-check.js", cssFileName: "paper-typing-budget-check" },
    },
  });

  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (wasmBytes[path]) {
      response.setHeader("Content-Type", "application/wasm");
      response.end(wasmBytes[path]);
      return;
    }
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-typing-budget-check.css"><script type="module" src="/paper-typing-budget-check.js"></script></body>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local paper typing server did not start");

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
  // Polls an expression until it is truthy, up to `seconds`.
  const poll = async (expression, seconds) => {
    for (let attempt = 0; attempt < seconds * 10; attempt++) {
      if (await evaluate(expression).catch(() => false)) return true;
      await wait(100);
    }
    return false;
  };
  await send("Runtime.enable");
  await send("Page.enable");

  for (const [name, spec] of Object.entries(specs)) {
    if (name === "latex" && !mirrorUrl) {
      results[name] = { skipped: "no LATEXML_MIRROR_URL" };
      continue;
    }
    const needed = { org: ["org", "markdown"], typst: ["typst", "typst-syntax"], markdown: ["markdown"], quarto: ["markdown"], latex: [] }[name];
    const missing = needed.filter((module) => !modules[module]);
    if (missing.length) {
      results[name] = { skipped: "missing wasm " + missing.join(", ") };
      continue;
    }
    errors = [];
    try {
      await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/?format=${name}` });
      await send("Page.bringToFront");
      if (!(await poll("Boolean(window.typingCheckReady && document.querySelector('.cm-editor'))", 10))) throw new Error("Editor did not mount in Chromium");

      // Blocks are drawn first (LaTeX only after a compile, which takes seconds).
      const limit = name === "latex" ? 60 : 20;
      if (!(await poll("window.paperCount() > 0", limit))) throw new Error(`no rendered paper blocks within ${limit} s`);

      // Move to the middle paragraph, and wait for blocks drawn there.
      await evaluate("window.placeCaret()");
      await wait(1000);
      if (!(await poll("window.paperCount() > 0", limit))) throw new Error(`no rendered paper blocks around the caret within ${limit} s`);
      await wait(500);


      // Typing.
      const before = await evaluate("window.docUpdates");
      const work = [];
      for (const character of text) {
        await send("Input.insertText", { text: character });
        const frame = await evaluate("window.frameCost()");
        work.push((await evaluate("window.inputCost")) + frame);
      }
      const applied = (await evaluate("window.docUpdates")) - before;
      const blocks = await evaluate("window.paperCount()");
      const net = work.slice(WARMUP);
      const entry = {
        blocks,
        applied,
        p50: percentile(net, 0.5),
        p95: percentile(net, 0.95),
        max: Math.max(...net),
      };
      entry.typed = await evaluate(`window.docHas(${JSON.stringify(text.trim().slice(0, 40))})`);
      await wait(300);
      entry.errors = [...errors];
      results[name] = entry;
    } catch (error) {
      results[name] = { failure: String(error?.message ?? error), errors: [...errors] };
    }
  }

  // The table.
  console.log(`paper-typing-budget: results (ms of main-thread work per keystroke; budgets p50 <= ${BUDGET_P50}, p95 <= ${BUDGET_P95})`);
  console.log(["format".padEnd(9), "lines".padStart(6), "p50".padStart(7), "p95".padStart(7), "max".padStart(7), "blocks".padStart(7), "status"].join(" "));
  const failures = [];
  for (const [name, entry] of Object.entries(results)) {
    const spec = specs[name];
    if (entry.skipped) {
      console.log([name.padEnd(9), String(spec.lineCount).padStart(6), "skip".padStart(7), "", "", "", "", "", entry.skipped].join(" "));
      continue;
    }
    if (entry.failure) {
      console.log([name.padEnd(9), String(spec.lineCount).padStart(6), "-".padStart(7), "-".padStart(7), "-".padStart(7), "-".padStart(8), "-".padStart(9), "-".padStart(7), "FAIL"].join(" "));
      failures.push(`${name}: ${entry.failure}`);
      continue;
    }
    const problems = [];
    if (entry.p50 > BUDGET_P50) problems.push(`p50 ${fixed(entry.p50)} ms over budget ${BUDGET_P50}`);
    if (entry.p95 > BUDGET_P95) problems.push(`p95 ${fixed(entry.p95)} ms over budget ${BUDGET_P95}`);
    if (entry.applied < KEYSTROKES) problems.push(`only ${entry.applied} of ${KEYSTROKES} keystrokes changed the document`);
    if (!entry.typed) problems.push("the typed text is not in the document");
    if (entry.blocks < 1) problems.push("no rendered blocks on screen after typing");
    if (entry.errors.length) problems.push("page errors: " + entry.errors.join(" ; "));
    console.log([name.padEnd(9), String(spec.lineCount).padStart(6), fixed(entry.p50).padStart(7), fixed(entry.p95).padStart(7), fixed(entry.max).padStart(7), String(entry.blocks).padStart(7), problems.length ? "FAIL" : "ok"].join(" "));
    for (const problem of problems) failures.push(`${name}: ${problem}`);
  }
  for (const failure of failures) console.log("paper-typing-budget: FAILED " + failure);

  assert.ok(Object.values(results).some((entry) => !entry.skipped), "no format could be checked");
  assert.deepEqual(failures, [], ["Paper typing budget exceeded:", ...failures].join("\n"));
  console.log("paper-typing-budget: typing in paper mode is within budget in every checked format");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
