// EXPLORATORY browser test: how does editing behave next to hidden markup in
// the paper visual mode?
//
// The paper layer hides the markers of inline markup (Markdown `**`/`*`/`` ` ``,
// Org `*`/`/`/`~`, Typst `*`/`_`/`` ` ``) with Decoration.replace in the
// paragraph under the caret, and a token whose range touches the selection
// (inclusive at both ends) is "revealed", showing its markers. This script types
// real key sequences through CDP (Input.dispatchKeyEvent for keys,
// Input.insertText for text typed in insert mode, Input.dispatchMouseEvent for
// the click), so the editor's own keymaps, Vim included, handle them. It mounts
// the Editor with `visual: true, paper: true` on a Markdown, an Org and a Typst
// file with the real wasm modules, runs the scenarios below in a fresh editor
// each, and records a snapshot after every key (the editor settles for two
// animation frames and 50 ms first).
//
// Scenarios (Vim keys unless noted; "default" also runs 1, 2 and 5):
//   walk-right / walk-left   l and h (ArrowRight and ArrowLeft) across the paragraph
//   word-motions             w forward, b back, then e forward
//   x-bold-first-char, x-before-open-marker, dw-words, ciw-bold, D-plain
//                            deletes, each followed by u and a restore check
//   insert-backspace-after-close, insert-X-before-close, insert-X-after-close
//   vertical                 j and k from a column inside "words"
//   mouse                    a click in the middle of "bold" with the caret elsewhere
//
// How to read the trace (JSON at $TRACE, default paper-editing-trace.json in the
// temp dir). `scenarios[]` each hold `steps[]`; a step has
//   label, key        what was pressed ("goto" is a programmatic caret move)
//   head, col, lineNo caret position, column in its line, line number
//   doc               the document text, present only when it changed
//   lineSource        the source text of the caret's line
//   lineVisible       the .cm-line innerText of that line (what the user sees)
//   hidden            [{from, to, text}] source ranges with no visible DOM text
//   inside            true if head is strictly inside a hidden range
//   caretX, caretY    view.coordsAtPos(head) in screen px
//   endX              screen x of the word "end" on the line (layout jumps)
//   deletedHidden     for a step that deleted text: the deleted source and
//                     whether any of it was hidden in the previous snapshot
//   mode              vim mode (normal, insert, visual) or null
// `summary[]` lists per scenario: steps with the caret strictly inside a hidden
// range, steps that deleted hidden characters, the largest endX jump, and where
// l/h skipped or repeated positions. `violations` lists broken hard invariants.
//
// Hidden ranges are derived from the DOM: every text node of the caret's
// .cm-line is mapped with view.posAtDOM(node, 0) and covers its characters; the
// line positions no text node covers are hidden (replaced). Widgets
// (contenteditable=false) are ignored. This sees what the user sees, whatever
// the decoration set holds.
//
// Hard invariants asserted at the end, after the trace is written: motions
// never change the document, the document equals the original after every `u`,
// and the page throws no errors.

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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-editing-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);
const tracePath = process.env.TRACE || join(tmpdir(), "paper-editing-trace.json");

const wasm = {};
for (const [name, variable] of [["markdown", "LIBREPAPER_MARKDOWN_WASM"], ["org", "LIBREPAPER_ORG_WASM"], ["typst", "LIBREPAPER_TYPST_WASM"], ["typst-syntax", "LIBREPAPER_TYPST_SYNTAX_WASM"]]) {
  const bytes = readFileSync(process.env[variable] || join(root, "web/wasm", name + ".wasm"));
  wasm[name] = { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
}

const formats = {
  markdown: {
    ext: "md",
    open: "**",
    source: "Plain words **bold words** and *italic* plus `code` at the end.\n\nSecond paragraph line.\n",
  },
  org: {
    ext: "org",
    open: "*",
    source: "Plain words *bold words* and /italic/ plus ~code~ at the end.\n\nSecond paragraph line.\n",
  },
  typst: {
    ext: "typ",
    open: "*",
    source: "Plain words *bold words* and _italic_ plus `code` at the end.\n\nSecond paragraph line.\n",
  },
};
const samples = Object.fromEntries(Object.entries(formats).map(([name, spec]) => [name, { ext: spec.ext, source: spec.source }]));

// Page functions. They are copied into the generated entry as they stand and
// refer to its names (view, current, tick, samples, Editor ...).
async function mountEditor(format, keys) {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  if (current) {
    current.component.$destroy();
    current.host.remove();
    current.session.leave();
    current = null;
  }
  const host = document.createElement("main");
  host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";
  document.body.append(host);
  const session = joinSession({ send: () => {}, mayEdit: true });
  const file = session.addText("paper." + samples[format].ext, samples[format].source);
  const component = createClassComponent({
    component: Editor,
    target: host,
    props: { session, format, file, visual: VISUAL_ON, paper: VISUAL_ON, keys },
  });
  await tick();
  for (let attempt = 0; keys === "vim" && attempt < 200 && !host.querySelector(".cm-vim-panel"); attempt++) await wait(25);
  view = EditorView.findFromDOM(host.querySelector(".cm-editor"));
  globalThis.view = view;
  current = { component, host, session };
  let papers = 0;
  for (let attempt = 0; attempt < 150; attempt++) {
    papers = host.querySelectorAll(".cm-lp-paper").length;
    if (papers) break;
    await wait(100);
  }
  await wait(500);
  view.dispatch({ selection: { anchor: 0 } });
  view.focus();
  await tick();
  return { papers, doc: view.state.doc.toString() };
}

function snap() {
  const round = (value) => (value === null || value === undefined ? null : Math.round(value * 10) / 10);
  const head = view.state.selection.main.head;
  const doc = view.state.doc;
  const line = doc.lineAt(head);
  const anchorNode = view.domAtPos(line.from).node;
  const element = (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement)?.closest(".cm-line") ?? null;
  const covered = new Set();
  if (element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest("[contenteditable=false], .cm-widgetBuffer")) continue;
      const start = view.posAtDOM(node, 0);
      for (let index = 0; index < node.data.length; index++) covered.add(start + index);
    }
  }
  const hidden = [];
  if (element) {
    for (let position = line.from; position < line.to; position++) {
      if (covered.has(position)) continue;
      const last = hidden[hidden.length - 1];
      if (last && last.to === position) last.to = position + 1;
      else hidden.push({ from: position, to: position + 1 });
    }
    for (const range of hidden) range.text = doc.sliceString(range.from, range.to);
  }
  const caret = view.coordsAtPos(head);
  const endIndex = line.text.lastIndexOf("end");
  const endCoords = endIndex >= 0 ? view.coordsAtPos(line.from + endIndex) : null;
  const vim = view.cm?.state?.vim;
  return {
    head,
    lineFrom: line.from,
    col: head - line.from,
    lineNo: line.number,
    doc: doc.toString(),
    lineSource: line.text,
    lineVisible: element ? element.innerText : null,
    hidden,
    inside: hidden.some((range) => range.from < head && head < range.to),
    caretX: round(caret?.left),
    caretY: round(caret?.top),
    endX: round(endCoords?.left),
    mode: vim ? (vim.insertMode ? "insert" : vim.visualMode ? "visual" : "normal") : null,
  };
}

function wordRect(word) {
  const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.data.indexOf(word);
    if (index < 0) continue;
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + word.length);
    const box = range.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height };
  }
  return null;
}

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const samples = ${JSON.stringify(samples)};`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(Object.fromEntries(Object.entries(wasm).map(([name, { digest }]) => [name, `/wasm/${digest}/${name}.wasm`])))};`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `let view = null;`, `const VISUAL_ON = ${process.env.VISUAL !== "0"};`,
  `let current = null;`,
  `window.mountEditor = ${mountEditor.toString()};`,
  `window.snap = ${snap.toString()};`,
  `window.wordRect = ${wordRect.toString()};`,
  `window.editingReady = true;`,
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
      lib: { entry, formats: ["es"], fileName: () => "paper-editing-check.js", cssFileName: "paper-editing-check" },
    },
  });

  const modules = Object.fromEntries(Object.entries(wasm).map(([name, { digest, bytes }]) => [`/wasm/${digest}/${name}.wasm`, bytes]));
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (modules[path]) {
      response.setHeader("Content-Type", "application/wasm");
      response.end(modules[path]);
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-editing-check.css"><script type="module" src="/paper-editing-check.js"></script></body>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local paper editing server did not start");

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
    ready = await evaluate("Boolean(window.editingReady)");
    if (ready) break;
    await wait(100);
  }
  assert.equal(ready, true, "the page did not load in Chromium");

  // Two animation frames plus 50 ms.
  const settle = () => evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))))");

  const named = { Escape: 27, Backspace: 8, ArrowRight: 39, ArrowLeft: 37, Enter: 13 };
  const sendKey = async (name) => {
    let parameters;
    if (named[name]) parameters = { key: name, code: name, windowsVirtualKeyCode: named[name] };
    else {
      const upper = name !== name.toLowerCase();
      parameters = {
        key: name,
        code: "Key" + name.toUpperCase(),
        windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0),
        text: name,
        modifiers: upper ? 8 : 0,
      };
    }
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...parameters });
    const { text, ...up } = parameters;
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...up });
  };

  // Positions in the sample, per format.
  const layout = (format) => {
    const { source, open } = formats[format];
    const boldAt = source.indexOf("bold words");
    return {
      source,
      markerLength: open.length,
      boldAt,
      wordsAt: boldAt + "bold ".length,
      closeStart: boldAt + "bold words".length,
      closeEnd: boldAt + "bold words".length + open.length,
      beforeOpen: boldAt - open.length - 1,
      secondParagraph: source.indexOf("Second"),
      firstLineEnd: source.indexOf("\n"),
    };
  };

  const traces = [];
  const violations = [];
  const scenario = async (format, keys, name, options, run) => {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
    const mounted = await evaluate(`mountEditor(${JSON.stringify(format)}, ${JSON.stringify(keys)})`);
    const where = layout(format);
    const record = { format, keys, name, papersAtStart: mounted.papers, steps: [] };
    traces.push(record);
    let previous = null;
    const take = async (label, key, extra = {}) => {
      await settle();
      const snapshot = await evaluate("snap()");
      const step = { label, key, ...snapshot, ...extra };
      if (!previous || previous.doc !== snapshot.doc) step.doc = snapshot.doc;
      else delete step.doc;
      if (previous && previous.doc !== snapshot.doc) {
        // Which source characters did this step remove, and were they hidden just before?
        const a = previous.doc;
        const b = snapshot.doc;
        let prefix = 0;
        while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
        let suffix = 0;
        while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
        const deleted = a.slice(prefix, a.length - suffix);
        if (deleted) {
          const hiddenNow = [];
          for (let index = 0; index < deleted.length; index++) {
            if (previous.hidden.some((range) => range.from <= prefix + index && prefix + index < range.to)) hiddenNow.push(deleted[index]);
          }
          step.deletedHidden = { deleted, from: prefix, hiddenCharacters: hiddenNow.join(""), anyHidden: hiddenNow.length > 0 };
        }
      }
      if (options.motion && snapshot.doc !== where.source) violations.push(`${format}/${keys}/${name}: motion "${label}" changed the document`);
      if (key === "u" && name !== "ciw-then-x" && snapshot.doc !== where.source) violations.push(`${format}/${keys}/${name}: after u the document is ${JSON.stringify(snapshot.doc)}`);
      previous = { doc: snapshot.doc, hidden: snapshot.hidden };
      record.steps.push(step);
      return snapshot;
    };
    const api = {
      where,
      source: where.source,
      take,
      press: async (name, label) => {
        await sendKey(name);
        return take(label ?? name, name);
      },
      type: async (text) => {
        await send("Input.insertText", { text });
        return take("type " + text, "insertText:" + text);
      },
      goto: async (position) => {
        await evaluate(`view.dispatch({ selection: { anchor: ${position} } })`);
        return take("goto " + position, "goto");
      },
      send,
    };
    await take("start", "start");
    await evaluate("view.focus()");
    await run(api);
  };

  // Walks a motion key until the caret stops moving for two presses.
  const walk = async (api, key, limit) => {
    let stuck = 0;
    let last = (await api.take("walk start", "none")).head;
    for (let index = 0; index < limit && stuck < 2; index++) {
      const now = await api.press(key);
      stuck = now.head === last ? stuck + 1 : 0;
      last = now.head;
    }
  };

  for (const format of Object.keys(formats)) {
    const where = layout(format);
    const lineLength = where.firstLineEnd;

    // Default keys: scenarios 1, 2 and 5.
    await scenario(format, "default", "walk-right", { motion: true, walk: true }, async (api) => {
      await api.goto(0);
      await walk(api, "ArrowRight", lineLength + 3);
    });
    await scenario(format, "default", "walk-left", { motion: true, walk: true }, async (api) => {
      await api.goto(where.firstLineEnd);
      await walk(api, "ArrowLeft", lineLength + 3);
    });
    await scenario(format, "default", "backspace-after-close", {}, async (api) => {
      await api.goto(where.closeEnd);
      await api.press("Backspace");
    });
    await scenario(format, "default", "type-X-before-close", {}, async (api) => {
      await api.goto(where.closeStart);
      await api.type("X");
    });
    await scenario(format, "default", "type-X-after-close", {}, async (api) => {
      await api.goto(where.closeEnd);
      await api.type("X");
    });

    // Vim keys.
    await scenario(format, "vim", "walk-right", { motion: true, walk: true }, async (api) => {
      await api.goto(0);
      await walk(api, "l", lineLength + 3);
    });
    await scenario(format, "vim", "walk-left", { motion: true, walk: true }, async (api) => {
      await api.goto(where.firstLineEnd - 1);
      await walk(api, "h", lineLength + 3);
    });
    await scenario(format, "vim", "word-motions", { motion: true }, async (api) => {
      await api.goto(0);
      await walk(api, "w", 16);
      await walk(api, "b", 16);
      await api.goto(0);
      await walk(api, "e", 16);
    });
    await scenario(format, "vim", "x-bold-first-char", {}, async (api) => {
      await api.goto(where.boldAt);
      await api.press("x");
      await api.press("u");
    });
    await scenario(format, "vim", "x-before-open-marker", {}, async (api) => {
      await api.goto(where.beforeOpen);
      await api.press("x");
      await api.press("u");
    });
    await scenario(format, "vim", "dw-words", {}, async (api) => {
      await api.goto(where.wordsAt);
      await api.press("d");
      await api.press("w");
      await api.press("u");
    });
    await scenario(format, "vim", "ciw-bold", {}, async (api) => {
      await api.goto(where.boldAt);
      for (const key of "ciw") await api.press(key);
      for (const key of "big") await api.press(key);
      await api.press("Escape");
      await api.press("u");
    });
    // After the change, a later normal-mode edit is its own undo step: one u
    // removes only the x, and the changed word stays changed.
    await scenario(format, "vim", "ciw-then-x", {}, async (api) => {
      await api.goto(where.boldAt);
      for (const key of "ciw") await api.press(key);
      for (const key of "big") await api.press(key);
      await api.press("Escape");
      await api.goto(2);
      await api.press("x");
      const changed = (await api.press("u")).doc;
      if (!changed.includes("big") || changed !== where.source.replace("bold words", "big words")) violations.push(`${format}/vim/ciw-then-x: one u after x gave ${JSON.stringify(changed)}`);
      await api.press("u");
    });
    // A slow insert session (keys more than a second apart) is still one undo step.
    await scenario(format, "vim", "slow-insert", {}, async (api) => {
      await api.goto(2);
      await api.press("i");
      for (const key of "ab") { await api.press(key); await new Promise((done) => setTimeout(done, 1300)); }
      await api.press("Escape");
      await api.press("u");
    });
    await scenario(format, "vim", "D-plain", {}, async (api) => {
      await api.goto(2);
      await api.press("D");
      await api.press("u");
    });
    await scenario(format, "vim", "insert-backspace-after-close", {}, async (api) => {
      await api.goto(where.closeEnd);
      await api.press("i");
      await api.press("Backspace");
      await api.press("Escape");
      await api.press("u");
    });
    await scenario(format, "vim", "insert-X-before-close", {}, async (api) => {
      await api.goto(where.closeStart);
      await api.press("i");
      await api.type("X");
      await api.press("Escape");
      await api.press("u");
    });
    await scenario(format, "vim", "insert-X-after-close", {}, async (api) => {
      await api.goto(where.closeEnd);
      await api.press("i");
      await api.type("X");
      await api.press("Escape");
      await api.press("u");
    });
    await scenario(format, "vim", "vertical", { motion: true }, async (api) => {
      await api.goto(where.wordsAt + 2);
      await api.press("j");
      await api.press("k");
      await api.press("j");
      await api.press("k");
    });
    await scenario(format, "vim", "mouse", { motion: true }, async (api) => {
      await api.goto(where.secondParagraph);
      const rect = async (word) => evaluate(`wordRect(${JSON.stringify(word)})`);
      const before = { bold: await rect("bold"), words: await rect("words"), end: await rect("end") };
      const x = before.bold.left + before.bold.width / 2;
      const y = before.bold.top + before.bold.height / 2;
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await api.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
      }
      const step = await api.take("click middle of bold", "click");
      const after = { bold: await rect("bold"), words: await rect("words"), end: await rect("end") };
      const last = traces[traces.length - 1].steps[traces[traces.length - 1].steps.length - 1];
      last.click = {
        at: { x, y },
        boldRange: [where.boldAt, where.boldAt + 4],
        landedInsideBold: step.head > where.boldAt && step.head < where.boldAt + 4,
        before,
        after,
        boldMovedX: before.bold && after.bold ? Math.round((after.bold.left - before.bold.left) * 10) / 10 : null,
        endMovedX: before.end && after.end ? Math.round((after.end.left - before.end.left) * 10) / 10 : null,
      };
    });
  }

  // Summaries.
  const summary = [];
  for (const record of traces) {
    const steps = record.steps;
    const inside = steps.filter((step) => step.inside).map((step) => `${step.label}@${step.head}`);
    const deletedHidden = steps.filter((step) => step.deletedHidden?.anyHidden).map((step) => `${step.label}: deleted ${JSON.stringify(step.deletedHidden.deleted)} hidden ${JSON.stringify(step.deletedHidden.hiddenCharacters)}`);
    let jump = 0;
    let jumpAt = null;
    for (let index = 1; index < steps.length; index++) {
      const a = steps[index - 1].endX;
      const b = steps[index].endX;
      if (a === null || b === null) continue;
      if (Math.abs(b - a) > jump) {
        jump = Math.abs(b - a);
        jumpAt = steps[index].label + "@" + steps[index].head;
      }
    }
    const click = steps.find((step) => step.click)?.click;
    if (click) {
      for (const moved of [click.boldMovedX, click.endMovedX]) if (moved !== null && Math.abs(moved) > jump) jump = Math.abs(moved);
      jumpAt = (jumpAt ?? "") + " (click)";
    }
    let skipped = [];
    const walkRecord = record.name.startsWith("walk-");
    if (walkRecord) {
      const heads = steps.filter((step) => step.key !== "start" && step.key !== "goto" && step.key !== "none").map((step) => step.head);
      const first = steps.find((step) => step.key === "none")?.head;
      const sequence = [first, ...heads];
      let end = sequence.length - 1;
      while (end > 0 && sequence[end] === sequence[end - 1]) end--;
      const direction = record.name === "walk-right" ? 1 : -1;
      for (let index = 1; index <= end; index++) {
        const delta = sequence[index] - sequence[index - 1];
        if (delta !== direction) skipped.push(`press ${index}: ${sequence[index - 1]} -> ${sequence[index]} (${delta === 0 ? "repeat" : delta * direction > 1 ? "skip" : "backwards"})`);
      }
    }
    summary.push({
      format: record.format,
      keys: record.keys,
      name: record.name,
      insideHidden: inside,
      deletedHidden,
      maxLayoutJumpPx: Math.round(jump * 10) / 10,
      maxLayoutJumpAt: jumpAt,
      skippedOrRepeated: walkRecord ? skipped : undefined,
    });
  }

  writeFileSync(tracePath, JSON.stringify({ formats: samples, scenarios: traces, summary, violations, errors }, null, 2));
  console.log(`paper-editing-browser: trace written to ${tracePath}`);
  for (const item of summary) {
    console.log(`\n[${item.format} / ${item.keys} / ${item.name}]`);
    console.log(`  caret strictly inside hidden range: ${item.insideHidden.length ? item.insideHidden.join(", ") : "none"}`);
    console.log(`  deleted hidden characters: ${item.deletedHidden.length ? item.deletedHidden.join("; ") : "none"}`);
    console.log(`  largest layout jump: ${item.maxLayoutJumpPx}px${item.maxLayoutJumpAt ? " at " + item.maxLayoutJumpAt : ""}`);
    if (item.skippedOrRepeated) console.log(`  skipped or repeated: ${item.skippedOrRepeated.length ? item.skippedOrRepeated.join("; ") : "none"}`);
  }
  if (violations.length) console.log("\nViolations:\n" + violations.join("\n"));

  assert.deepEqual(violations, [], "hard invariants broken, see the trace");
  assert.equal(errors.length, 0, ["Browser errors or exceptions during the paper editing check:", ...errors].join("\n"));
  console.log("paper-editing-browser: no browser errors or exceptions");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
