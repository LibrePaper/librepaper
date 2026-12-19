// A browser-level check that the overlays painted into rendered paper blocks
// work in every format, not only Markdown (paper-overlays-browser.mjs covers
// that one in depth). The same sample, in Markdown, Org, Typst and LaTeX, has a
// commented word that is also a search match, an inline formula under a second
// comment, a tracked insertion and a tracked removal. With the caret in a third
// paragraph, the first two are rendered widgets, and each check looks at the
// paintings in them: comment marks, search marks, `.change-added`, the removed
// text, the formula wrapped whole, a click on the painted comment, and no page
// errors.
//
// Every check of every format runs and is recorded; a table is printed and the
// assertion comes last, so one run shows all the failures.
//
// Org and Typst use their real wasm (web/wasm, or LIBREPAPER_ORG_WASM,
// LIBREPAPER_TYPST_WASM, LIBREPAPER_TYPST_SYNTAX_WASM), served under
// digest-bearing URLs. LaTeX compiles through LaTeXML, which loads from a hosted
// mirror, so it needs LATEXML_MIRROR_URL: an https URL (or a loopback http URL)
// to the latex release directory of the mirror (`<asset-mirror>latex/<id>/`).
// Without it the LaTeX column is skipped with a printed line.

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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-overlays-formats-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);

// LaTeXML mirror, as in paper-latex-browser.mjs.
const mirrorInput = process.env.LATEXML_MIRROR_URL;
let mirrorUrl = "";
if (!mirrorInput) {
  console.log("paper-overlays-formats: no LATEXML_MIRROR_URL; skipping LaTeX (set it to the hosted LaTeXML mirror's latex release URL, <asset-mirror>latex/<id>/)");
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

// One sample per format. `word` is commented (c1) and is also the search query;
// `formula` is the inline formula, commented whole (c2); `inserted` is a tracked
// insertion (ch1); `gapBefore` is the text the removal is drawn in front of.
const specs = {
  markdown: {
    format: "markdown",
    path: "paper.md",
    word: "kestrel",
    formula: "$x^2$",
    inserted: "inserted",
    gapBefore: " ends",
    removed: "gone ",
    headingText: "Title",
    headingDelimiter: "# ",
    source: [
      "# Title",
      "",
      "First paragraph has *kestrel* and the area $x^2$ here.",
      "",
      "Second paragraph has an inserted word and ends.",
      "",
      "Caret paragraph.",
    ].join("\n"),
  },
  org: {
    format: "org",
    path: "paper.org",
    word: "kestrel",
    formula: "\\(x^2\\)",
    inserted: "inserted",
    gapBefore: " ends",
    removed: "gone ",
    headingText: "Native heading",
    headingDelimiter: "* ",
    source: [
      "#+TITLE: Overlays",
      "",
      "* Native heading",
      "",
      "First paragraph has *kestrel* and the area \\(x^2\\) here.",
      "",
      "Second paragraph has an inserted word and ends.",
      "",
      "Caret paragraph.",
    ].join("\n"),
  },
  typst: {
    format: "typst",
    path: "paper.typ",
    word: "kestrel",
    formula: "$x^2$",
    inserted: "inserted",
    gapBefore: " ends",
    removed: "gone ",
    headingText: "Title",
    headingDelimiter: "= ",
    source: [
      "= Title",
      "",
      "First paragraph has _kestrel_ and the area $x^2$ here.",
      "",
      "Second paragraph has an inserted word and ends.",
      "",
      "Caret paragraph.",
    ].join("\n"),
  },
  latex: {
    format: "latex",
    path: "paper.tex",
    word: "kestrel",
    formula: "$x^2$",
    inserted: "inserted",
    gapBefore: " ends",
    removed: "gone ",
    source: [
      "\\documentclass{article}",
      "\\begin{document}",
      "",
      "First paragraph has \\textbf{kestrel} and the area $x^2$ here.",
      "",
      "Second paragraph has an inserted word and ends.",
      "",
      "Caret paragraph.",
      "",
      "\\end{document}",
    ].join("\n"),
  },
};

// Runs in the page. It refers only to names the generated entry defines (view,
// tick, setCommentMarks, setChangeMarks, spec), so its source is copied into the
// entry as it stands. It never throws on a failed check: each check is recorded.
async function overlayCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const settle = async () => {
    await tick();
    await wait(300);
  };
  const poll = async (test, seconds) => {
    for (let attempt = 0; attempt < seconds * 10; attempt++) {
      try {
        if (test()) return true;
      } catch {
        // keep polling
      }
      await wait(100);
    }
    return false;
  };
  const checks = {};
  const record = (name, ok, detail) => {
    checks[name] = { ok: Boolean(ok), detail: ok ? "" : String(detail ?? "") };
  };
  const source = spec.source;
  const papers = () => Array.from(document.querySelectorAll(".cm-editor .cm-lp-paper"));
  const paperWith = (text) => papers().find((node) => node.textContent.includes(text)) ?? null;
  const joined = (block, selector) => Array.from(block?.querySelectorAll(selector) ?? [], (node) => node.textContent).join("");
  const UNIT = "span[data-math-style], math";

  // LaTeX blocks are drawn only after a compile, which takes seconds.
  const drawn = await poll(() => paperWith("First paragraph") && paperWith("Second paragraph"), 60);
  record("rendered", drawn, "the first two paragraphs were not drawn as rendered blocks within 60 s: " + papers().map((node) => JSON.stringify(node.textContent.slice(0, 40))).join(" | "));
  if (!drawn) return { checks };

  const wordAt = source.indexOf(spec.word);
  const formulaAt = source.indexOf(spec.formula);
  const insertedAt = source.indexOf(spec.inserted);
  const gapAt = source.indexOf(spec.gapBefore);
  view.dispatch({
    effects: [
      setCommentMarks.of([
        { id: "c1", from: wordAt, to: wordAt + spec.word.length, highlight: true, color: "#ffcc00", selected: false },
        { id: "c2", from: formulaAt, to: formulaAt + spec.formula.length, highlight: true, color: "#00ccff", selected: false },
      ]),
      setChangeMarks.of({
        changes: [{ id: "ch1", who: "ada", author: "Ada", from: insertedAt, to: insertedAt + spec.inserted.length }],
        gaps: [{ id: "g1", at: gapAt, fragments: [{ change: "ch1", text: spec.removed }] }],
        me: { who: "bob" },
        selected: null,
      }),
    ],
  });
  await settle();

  // The blocks may be redrawn (LaTeX recompiles); read them afresh each time.
  const first = () => paperWith("First paragraph");
  const second = () => paperWith("Second paragraph");

  // 1. The commented word, possibly inside bold or emphasis.
  await poll(() => joined(first(), ".cm-comment-mark-highlight[data-comment-id='c1']") === spec.word, 15);
  const comment = joined(first(), ".cm-comment-mark-highlight[data-comment-id='c1']");
  record("comment", comment === spec.word, `comment text ${JSON.stringify(comment)}, block ${JSON.stringify(first()?.textContent)}`);

  // 2. The search match around the same word.
  await poll(() => joined(first(), ".cm-searchMatch") === spec.word, 15);
  const search = joined(first(), ".cm-searchMatch");
  record("search", search === spec.word, `search text ${JSON.stringify(search)}`);

  // 3. The tracked insertion.
  await poll(() => joined(second(), ".change-added[data-change='ch1']") === spec.inserted, 15);
  const added = joined(second(), ".change-added[data-change='ch1']");
  record("insertion", added === spec.inserted, `insertion text ${JSON.stringify(added)}`);

  // 4. The removed text, drawn at its gap.
  await poll(() => joined(second(), ".change-removed[data-change='ch1']").trim() === spec.removed.trim(), 15);
  const removed = joined(second(), ".change-removed[data-change='ch1']");
  record("removal", removed.trim() === spec.removed.trim(), `removed text ${JSON.stringify(removed)}`);

  // 5. The comment over the formula wraps the formula whole.
  await poll(() => first()?.querySelector(".cm-comment-mark-highlight[data-comment-id='c2']"), 15);
  const units = Array.from(first()?.querySelectorAll(UNIT) ?? []).filter((node) => !node.parentElement.closest(UNIT));
  const wrapped = units.length > 0 && units.every((node) => Boolean(node.closest(".cm-comment-mark-highlight[data-comment-id='c2']")));
  const formulaMarks = first()?.querySelectorAll(".cm-comment-mark-highlight[data-comment-id='c2']").length ?? 0;
  record("formula", wrapped && formulaMarks === 1, `formula units ${units.length}, wrapped ${wrapped}, c2 marks ${formulaMarks}`);

  // 6. A click on the painted comment selects the comment.
  const painted = first()?.querySelector(".cm-comment-mark-highlight[data-comment-id='c1']");
  if (!painted) {
    record("click", false, "no painted c1 mark to click");
  } else {
    painted.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    painted.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    record("click", window.commentClicks.length === 1 && window.commentClicks[0] === "c1", `oncomment calls ${JSON.stringify(window.commentClicks)}`);
  }
  if (spec.headingDelimiter) {
    view.dispatch({ selection: { anchor: source.indexOf(spec.headingText) + 2 } });
    await settle();
    const delimiter = Array.from(document.querySelectorAll(".cm-lp-paper-heading-delimiter"), (node) => node.textContent).join("");
    record("heading delimiters", delimiter === spec.headingDelimiter, `heading delimiter text ${JSON.stringify(delimiter)}`);
  }
  return { checks, docUnchanged: view.state.doc.toString() === source };
}

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import * as latex from ${JSON.stringify(join(root, "web/src/lib/latex.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { setCommentMarks } from ${JSON.stringify(join(root, "web/src/lib/source-comment-marks.js"))};`,
  `import { setChangeMarks } from ${JSON.stringify(join(root, "web/src/lib/change-marks.js"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const specs = ${JSON.stringify(specs)};`,
  `const spec = specs[new URLSearchParams(location.search).get("format")];`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(modules)};`,
  `if (spec.format === "latex") latex.at(${JSON.stringify(mirrorUrl)});`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `window.commentClicks = [];`,
  `const host = document.createElement("main");`,
  `host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";`,
  `document.body.append(host);`,
  `const session = joinSession({ send: () => {}, mayEdit: true });`,
  `const file = session.addText(spec.path, spec.source);`,
  `createClassComponent({`,
  `  component: Editor,`,
  `  target: host,`,
  `  props: { session, format: spec.format, file, visual: true, paper: true, searchQuery: { query: spec.word }, oncomment: (id) => window.commentClicks.push(id) },`,
  `});`,
  `await tick();`,
  `const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));`,
  `view.dispatch({ selection: { anchor: spec.source.indexOf("Caret paragraph") + 3 } });`,
  `window.overlayCheck = ${overlayCheck.toString()};`,
  `window.overlayCheckReady = true;`,
  "",
].join("\n");

writeFileSync(entry, pageSource);
let server;
let browser;
let socket;
let errors = [];
const results = {};
const checkNames = ["rendered", "comment", "search", "insertion", "removal", "formula", "click", "heading delimiters", "errors"];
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
      lib: { entry, formats: ["es"], fileName: () => "paper-overlays-formats-check.js", cssFileName: "paper-overlays-formats-check" },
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-overlays-formats-check.css"><script type="module" src="/paper-overlays-formats-check.js"></script></body>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local paper overlays server did not start");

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
  let page;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const browserInfo = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json());
      page = browserInfo.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
    } catch {
      // Chromium may not be ready to serve the target list yet.
    }
    if (page) break;
    await wait(100);
  }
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

  for (const name of Object.keys(specs)) {
    if (name === "latex" && !mirrorUrl) {
      results[name] = { skipped: "no LATEXML_MIRROR_URL" };
      continue;
    }
    const needed = { org: ["org", "markdown"], typst: ["typst", "typst-syntax"], markdown: ["markdown"], latex: [] }[name];
    const missing = needed.filter((module) => !modules[module]);
    if (missing.length) {
      results[name] = { skipped: "missing wasm " + missing.join(", ") };
      continue;
    }
    errors = [];
    try {
      await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/?format=${name}` });
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        ready = await evaluate("Boolean(window.overlayCheckReady && document.querySelector('.cm-editor'))").catch(() => false);
        if (ready) break;
        await wait(100);
      }
      if (!ready) throw new Error("Editor did not mount in Chromium");
      const result = await evaluate("overlayCheck()");
      result.checks.docUnchanged = { ok: result.docUnchanged !== false, detail: "painting changed the document" };
      await wait(300);
      result.checks.errors = { ok: errors.length === 0, detail: errors.join(" ; ") };
      results[name] = result.checks;
    } catch (error) {
      results[name] = { rendered: { ok: false, detail: String(error?.message ?? error) }, errors: { ok: errors.length === 0, detail: errors.join(" ; ") } };
    }
  }

  // The table: one row per check, one column per format.
  const formats = Object.keys(specs);
  const cell = (format, check) => {
    const entry = results[format];
    if (entry.skipped) return "skip";
    return entry[check] ? (entry[check].ok ? "ok" : "FAIL") : "-";
  };
  const rows = [...checkNames, "docUnchanged"];
  console.log("paper-overlays-formats: results");
  console.log(["check".padEnd(14), ...formats.map((format) => format.padEnd(9))].join(" "));
  for (const check of rows) console.log([check.padEnd(14), ...formats.map((format) => cell(format, check).padEnd(9))].join(" "));
  const failures = [];
  for (const format of formats) {
    const entry = results[format];
    if (entry.skipped) {
      console.log(`paper-overlays-formats: ${format} skipped (${entry.skipped})`);
      continue;
    }
    for (const [check, outcome] of Object.entries(entry)) {
      if (!outcome.ok) failures.push(`${format}/${check}: ${outcome.detail}`);
    }
  }
  for (const failure of failures) console.log("paper-overlays-formats: FAILED " + failure);

  assert.ok(Object.values(results).some((entry) => !entry.skipped), "no format could be checked");
  assert.deepEqual(failures, [], ["Paper overlay checks failed:", ...failures].join("\n"));
  console.log("paper-overlays-formats: overlays are painted in every checked format");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
