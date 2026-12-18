// A browser-level check that LaTeX files work in the paper view. The document's
// paragraphs are drawn as rendered widgets (`.cm-lp-paper`), the title block from
// \maketitle is drawn with the title, and the caret in a paragraph shows its
// source, with the inline markup's classes kept and its LaTeX commands hidden.
// An edit to a paragraph is recompiled as a fragment and drawn again.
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
  console.log("paper-latex-browser: no LATEXML_MIRROR_URL; skipping (set it to the hosted LaTeXML mirror's latex release URL, <asset-mirror>latex/<id>/)");
  process.exit(0);
}
const mirrorUrl = mirrorInput.replace(/\/?$/, "/");
if (!/^https:\/\//i.test(mirrorUrl) && !/^http:\/\/127\.0\.0\.1[:/]/.test(mirrorUrl)) throw new Error("LATEXML_MIRROR_URL must use HTTPS");

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-latex-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);

const sample = [
  "\\documentclass{article}",
  "\\title{Paper Check}",
  "\\author{Ada Writer}",
  "\\begin{document}",
  "\\maketitle",
  "\\begin{abstract}",
  "A short abstract should appear as rendered text after the title.",
  "\\end{abstract}",
  "",
  "\\section{Intro}",
  "",
  "First paragraph with \\textbf{bold words} and \\emph{italic words} here. Then $x^2$ follows.",
  "The text carries on over a second source line of the same paragraph,",
  "and wraps in the same way here, so the source is hard wrapped at about",
  "seventy columns the way that many LaTeX sources are written by hand.",
  "",
  "Second paragraph stays plain.",
  "",
  "\\end{document}",
].join("\n");

// Runs in the page. It refers only to names the generated entry defines
// (view, tick), so its source is copied into the entry as it stands.
async function paperCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const settle = async () => {
    await tick();
    await wait(300);
  };
  // LaTeXML compiles take 1 to 8 seconds, so the polls run every 200 ms for up to `seconds`.
  const poll = async (test, seconds) => {
    for (let attempt = 0; attempt < seconds * 5; attempt++) {
      if (test()) return true;
      await wait(200);
    }
    return false;
  };
  const editor = view.dom;
  const papers = () => Array.from(editor.querySelectorAll(".cm-lp-paper"));
  const hasHeader = (node) => Boolean(node.querySelector("header.title-block"));
  const paragraphs = () => papers().filter((node) => !hasHeader(node));
  const titleBlock = () => editor.querySelector(".cm-lp-paper header.title-block");
  const paragraphLine = () => Array.from(editor.querySelectorAll(".cm-content .cm-line"))
    .find((node) => node.textContent.includes("bold words")) ?? null;
  const styled = (line, kind) => Array.from(line?.querySelectorAll(".cm-lp-paper-" + kind) ?? [], (node) => node.innerText);

  // Check 1: the caret at the document end. The paragraphs are drawn as widgets,
  // and the title block from \maketitle is drawn with the title.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const drawn = await poll(() => titleBlock() !== null
    && paragraphs().some((node) => node.textContent.includes("Second paragraph stays plain"))
    && papers().some((node) => node.textContent.includes("A short abstract should appear as rendered text after the title.")), 60);
  const first = {
    paragraph: paragraphs().some((node) => node.textContent.includes("Second paragraph stays plain")),
    author: paragraphs().some((node) => node.textContent.includes("Ada Writer")),
    title: titleBlock()?.textContent ?? null,
    abstract: papers().some((node) => node.textContent.includes("A short abstract should appear as rendered text after the title.")),
    rawAbstractControls: ["\\begin{abstract}", "\\end{abstract}", "\\begin{document}"].some((text) => editor.innerText.includes(text)),
  };

  // Check 2: the caret two letters into "First" shows the first paragraph's source.
  // Its strong span keeps the strong class, and its \textbf{ command stays hidden.
  const source = view.state.doc.toString();
  view.dispatch({ selection: { anchor: source.indexOf("First") + 2 } });
  await settle();
  await poll(() => styled(paragraphLine(), "strong").length > 0, 30);
  const inside = {
    visible: paragraphLine()?.innerText ?? null,
    strong: styled(paragraphLine(), "strong"),
  };
  // Check 2a: the caret is in the paragraph but outside $x^2$, so the formula is drawn.
  const mathDrawn = await poll(() => editor.querySelector(".cm-lv-math-inline .katex") !== null, 30);

  // Check 2b: the four source lines of the first paragraph show as one line with the
  // caret in it, and the Second paragraph's top is the same as with the caret parked.
  const wrappedLines = () => Array.from(editor.querySelectorAll(".cm-content .cm-line"))
    .filter((node) => /First paragraph|carries on|wraps in the same way|seventy columns/.test(node.textContent));
  const belowTop = () => paragraphs().find((node) => node.textContent.includes("Second paragraph"))?.getBoundingClientRect().top ?? null;
  await poll(() => wrappedLines().length > 0 && belowTop() !== null, 30);
  const joined = { lines: wrappedLines().length, insideTop: belowTop(), parkedTop: null, unchanged: null };
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  await poll(() => belowTop() !== null, 30);
  joined.parkedTop = belowTop();
  joined.unchanged = view.state.doc.toString() === source;

  // Check 3: a word is added to the second paragraph, and the caret goes to the end.
  // The edited block is recompiled as a fragment and drawn again.
  const anchor = view.state.doc.toString().indexOf("Second paragraph") + "Second paragraph".length;
  view.dispatch({ changes: { from: anchor, insert: " NEWWORD" } });
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const redrawn = await poll(() => paragraphs().some((node) => node.textContent.includes("NEWWORD")), 30);

  // Check 4: a character typed into the caret paragraph keeps it styled while its
  // compile is pending, and the paragraph below does not move.
  const secondTop = () => paragraphs().find((node) => node.textContent.includes("Second paragraph"))?.getBoundingClientRect().top ?? null;
  const strongCount = () => paragraphLine()?.querySelectorAll(".cm-lp-paper-strong").length ?? 0;
  // Reads on every animation frame for `milliseconds`, starting now.
  const frames = (milliseconds, read) => new Promise((resolve) => {
    const started = performance.now();
    const samples = [];
    const frame = () => {
      samples.push(read());
      if (performance.now() - started < milliseconds) requestAnimationFrame(frame);
      else resolve(samples);
    };
    requestAnimationFrame(frame);
  });
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("First") + 2 } });
  await settle();
  await poll(() => strongCount() > 0 && secondTop() !== null, 30);
  const baseline = secondTop();
  const caret = view.state.selection.main.head;
  view.dispatch({ changes: { from: caret, insert: "x" }, selection: { anchor: caret + 1 }, userEvent: "input.type" });
  const typing = await frames(1200, () => ({ strong: strongCount(), top: secondTop() }));

  // Check 5: the caret leaves the edited paragraph. Its markup stays hidden, so
  // the text "\textbf{" is never visible while the paragraph is recompiled.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const leaving = await frames(1500, () => view.dom.innerText.includes("\\textbf{"));

  return {
    drawn: Boolean(drawn),
    first,
    inside,
    joined,
    mathDrawn,
    edit: { redrawn: Boolean(redrawn) },
    typing: { baseline, samples: typing },
    leaving: { visible: leaving },
  };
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
  `  props: { session, format: "latex", file, visual: true, paper: true },`,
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
      lib: { entry, formats: ["es"], fileName: () => "paper-latex-check.js", cssFileName: "paper-latex-check" },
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-latex-check.css"><script type="module" src="/paper-latex-check.js"></script></body>');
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
  await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    ready = await evaluate("Boolean(window.paperCheckReady && document.querySelector('#latex-host .cm-editor'))");
    if (ready) break;
    await wait(100);
  }
  assert.equal(ready, true, "The Editor did not mount in Chromium");

  const result = await evaluate("paperCheck()");

  assert.equal(result.first.paragraph, true, "the paragraph after the title is not drawn as a rendered widget");
  assert.equal(result.first.abstract, true, "the abstract text is not visible after the title");
  assert.equal(result.first.rawAbstractControls, false, "raw abstract or document environment controls are visible");
  assert.ok(result.first.title?.includes("Paper Check"), `the title block does not show "Paper Check" (got ${JSON.stringify(result.first.title)})`);
  assert.equal(result.first.author, false, "the author is drawn in a paragraph widget");
  assert.equal(result.drawn, true, "the paper view drew no title block or paragraph widget within 60 s");
  console.log("paper-latex-browser: the paragraphs are drawn as rendered widgets, and the title block shows the title");

  assert.ok(result.inside.visible !== null, "the caret in the first paragraph shows no source line");
  assert.ok(result.inside.strong.includes("bold words"), "the bold span of the caret paragraph has no strong class");
  assert.equal(result.inside.visible.includes("\\textbf{"), false, "the \\textbf{ command is visible in the caret paragraph");
  assert.equal(result.joined.lines, 1, `the wrapped paragraph shows ${result.joined.lines} lines with the caret in it, not 1`);
  assert.ok(result.joined.insideTop !== null && result.joined.parkedTop !== null, "the Second paragraph is not drawn in the joined check");
  assert.ok(Math.abs(result.joined.insideTop - result.joined.parkedTop) <= 3, `the Second paragraph moved with the caret in the wrapped paragraph: ${result.joined.insideTop} vs ${result.joined.parkedTop}`);
  assert.equal(result.joined.unchanged, true, "the document text changed in the joined check");
  assert.equal(result.mathDrawn, true, "the inline math in the caret paragraph is not drawn by KaTeX with the caret outside it");
  console.log("paper-latex-browser: the caret in a paragraph shows its source, with the bold span kept and its command hidden");

  assert.equal(result.edit.redrawn, true, 'the edited paragraph was not drawn again with "NEWWORD" within 30 s');
  console.log("paper-latex-browser: an edited paragraph is recompiled and drawn again");

  assert.ok(result.typing.samples.length > 0, "no frames were sampled while typing");
  assert.ok(result.typing.samples.every((sample) => sample.strong > 0), `the caret paragraph lost its strong class while typing: ${JSON.stringify(result.typing.samples.map((sample) => sample.strong))}`);
  assert.notEqual(result.typing.baseline, null, "the Second paragraph widget is not drawn before typing");
  assert.ok(
    result.typing.samples.every((sample) => sample.top !== null && Math.abs(sample.top - result.typing.baseline) <= 1),
    `the Second paragraph moved while typing: ${JSON.stringify(result.typing.samples.map((sample) => sample.top))} from ${result.typing.baseline}`,
  );
  console.log("paper-latex-browser: the caret paragraph stays styled and the paragraph below does not move while typing");

  assert.equal(result.leaving.visible.some(Boolean), false, "the \\textbf{ command is visible after the caret left the edited paragraph");
  console.log("paper-latex-browser: the command stays hidden after the caret leaves the edited paragraph");

  assert.equal(errors.length, 0, ["Browser errors or exceptions during the paper LaTeX check:", ...errors].join("\n"));
  console.log("paper-latex-browser: no browser errors or exceptions");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
