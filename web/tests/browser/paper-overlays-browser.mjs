// A browser-level check for overlays inside paper blocks. The paper view draws
// every block the caret is not in as rendered HTML, and a decoration cannot
// reach into that HTML, so overlays.js paints copies: a comment mark, a
// tracked insertion and the text it removed are checked here in a block away
// from the caret, and then in the block holding the caret, where the source
// shows them as it always does.
//
// The Editor is mounted with `paper` and `visual` on a Markdown file, with the
// real markdown.wasm served under a digest-bearing URL, which the renderer
// requires.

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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-overlays-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);
const markdownWasm = process.env.LIBREPAPER_MARKDOWN_WASM || join(root, "web/wasm/markdown.wasm");
const markdownBytes = readFileSync(markdownWasm);
const digest = createHash("sha256").update(markdownBytes).digest("hex");

const sample = [
  "# Title",
  "",
  "First paragraph with *emphasis*, **strong**, a [link](https://example.org/x), `codeword`, [**important**](https://example.org/important), and *outer **inner** end*.",
  "",
  "Second paragraph has a tracked insertion here.",
  "",
  "Caret paragraph.",
  "",
  "The area is $\\pi r^2$ here.",
  "",
  "  Two-space indented paragraph.",
  "",
  "x",
  "",
  "End.",
  "",
  "A paragraph has a [multiline link](https://example.org/multiline\n\"title\").",
  "",
  "Following multiline paragraph.",
  "",
  "Final paragraph.",
].join("\n");

// Runs in the page. It refers only to names the generated entry defines
// (view, tick, setCommentMarks, setChangeMarks, samples), so its source is
// copied into the entry as it stands.
async function overlayCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const settle = async () => {
    await tick();
    await wait(300);
  };
  const poll = async (test) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (test()) return true;
      await wait(100);
    }
    return false;
  };
  const source = samples.paper;
  const papers = () => Array.from(document.querySelectorAll(".cm-editor .cm-lp-paper"));
  const paperWith = (text) => papers().find((node) => node.textContent.includes(text)) ?? null;

  const rendered = await poll(() => paperWith("First paragraph"));
  const renderedMarkdown = paperWith("First paragraph")?.innerText ?? null;
  const wordStyle = (root, word) => {
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.includes(word)) continue;
      const style = getComputedStyle(node.parentElement);
      return { color: style.color, fontWeight: style.fontWeight, fontStyle: style.fontStyle };
    }
    return null;
  };
  const renderedBlock = paperWith("First paragraph");
  const renderedStyles = {
    strong: wordStyle(renderedBlock, "strong"),
    codeword: wordStyle(renderedBlock, "codeword"),
    link: wordStyle(renderedBlock, "link"),
  };
  const renderedSpacing = paperWith("First paragraph")?.getBoundingClientRect().height ?? null;
  const markdownAt = (text) => source.indexOf(text);
  const markdownViews = [];
  for (const construct of ["emphasis", "strong", "link", "codeword", "important", "outer", "inner"]) {
    view.dispatch({ selection: { anchor: markdownAt(construct) } });
    await settle();
    const sourceLine = Array.from(document.querySelectorAll(".cm-editor .cm-line"))
      .find((node) => node.textContent.includes("First paragraph"));
    const styled = (kind) => Array.from(sourceLine.querySelectorAll(".cm-lp-paper-" + kind), (node) => node.innerText);
    markdownViews.push({
      construct,
      sourceText: sourceLine.innerText,
      emphasis: styled("emphasis"),
      strong: styled("strong"),
      links: styled("link"),
      code: styled("inline-code"),
      activeStyles: construct === "outer" ? {
        strong: wordStyle(sourceLine, "strong"),
        codeword: wordStyle(sourceLine, "codeword"),
        link: wordStyle(sourceLine, "link"),
      } : null,
      renderedStyles,
      sourcePreserved: view.state.doc.toString() === source,
    });
  }
  const editAt = markdownAt("emphasis") + "emphasis".length;
  view.dispatch({ selection: { anchor: editAt } });
  const editUsedActiveCaret = view.state.selection.main.head === editAt;
  view.dispatch({ changes: { from: view.state.selection.main.head, insert: "!" } });
  const markdownEdit = view.state.doc.toString() === source.slice(0, editAt) + "!" + source.slice(editAt);
  view.dispatch({ changes: { from: editAt, to: editAt + 1 } });
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const spacingAfter = paperWith("First paragraph")?.getBoundingClientRect().height ?? null;
  const yBeforeShort = paperWith("End.")?.getBoundingClientRect().y ?? null;
  view.dispatch({ selection: { anchor: source.indexOf("x\n") } });
  await settle();
  const shortLine = Array.from(document.querySelectorAll(".cm-editor .cm-line")).find((node) => node.textContent === "x");
  const shortParagraph = { active: Boolean(shortLine), endMarked: Boolean(shortLine?.classList.contains("cm-lp-paper-paragraph-end")), nextY: paperWith("End.")?.getBoundingClientRect().y ?? null };
  view.dispatch({ selection: { anchor: source.indexOf("Two-space indented") } });
  await settle();
  const indentLine = Array.from(document.querySelectorAll(".cm-editor .cm-line")).find((node) => node.textContent.includes("Two-space indented paragraph"));
  const indentedParagraph = { active: Boolean(indentLine), endMarked: Boolean(indentLine?.classList.contains("cm-lp-paper-paragraph-end")), rendered: Boolean(paperWith("Two-space indented paragraph")) };
  const nextMultilineYBefore = paperWith("Following multiline paragraph")?.getBoundingClientRect().y ?? null;
  view.dispatch({ selection: { anchor: source.indexOf("A paragraph has") } });
  await settle();
  const multilineLine = Array.from(document.querySelectorAll(".cm-editor .cm-line")).find((node) => node.textContent.includes("title"));
  const multilineLink = {
    lineHeight: parseFloat(getComputedStyle(multilineLine).lineHeight),
    sourceLine: multilineLine?.innerText ?? null,
    sourceKeepsNewline: view.state.doc.toString().includes("example.org/multiline\n\"title\""),
    nextYBefore: nextMultilineYBefore,
    nextYAfter: paperWith("Following multiline paragraph")?.getBoundingClientRect().y ?? null,
  };
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();

  // Inline math is drawn as its widget while the caret is away from it, and shows its source when the caret is inside it.
  const mathAt = source.indexOf("$\\pi");
  const mathLineText = () => Array.from(document.querySelectorAll(".cm-editor .cm-line"))
    .find((node) => node.textContent.includes("The area is"))?.innerText ?? null;
  view.dispatch({ selection: { anchor: source.indexOf("The area is") + 2 } });
  await settle();
  const mathAway = {
    widgets: view.contentDOM.querySelectorAll(".cm-lv-math-inline").length,
    lineText: mathLineText(),
  };
  view.dispatch({ selection: { anchor: mathAt + 3 } });
  await settle();
  const mathInside = { lineText: mathLineText() };
  view.dispatch({ selection: { anchor: source.indexOf("The area is") + 2 } });
  await settle();
  // KaTeX loads late, so the widget may first hold only its source.
  for (let tries = 0; tries < 50 && !view.contentDOM.querySelector(".cm-lv-math-inline .katex"); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const mathWidget = view.contentDOM.querySelector(".cm-lv-math-inline");
  const mathPress = { katex: Boolean(mathWidget?.querySelector(".katex")), from: mathAt, to: mathAt + "$\\pi r^2$".length, head: null };
  mathWidget?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  await settle();
  mathPress.head = view.state.selection.main.head;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();

  const emphasisAt = source.indexOf("emphasis");
  const insertionAt = source.indexOf("tracked insertion");
  const gapAt = source.indexOf("Second paragraph has a ") + "Second paragraph has a ".length;
  view.dispatch({
    effects: [
      setCommentMarks.of([{ id: "c1", from: emphasisAt, to: emphasisAt + "emphasis".length, highlight: true, color: "#ffcc00", selected: false }]),
      setChangeMarks.of({
        changes: [
          { id: "ch1", who: "ada", author: "Ada", from: insertionAt, to: insertionAt + "tracked insertion".length },
          { id: "ch2", who: "ada", author: "Ada", from: source.indexOf("example.org/x"), to: source.indexOf("example.org/x") + "example.org/x".length },
          { id: "ch3", who: "ada", author: "Ada", from: source.indexOf("**strong**"), to: source.indexOf("**strong**") + 2 },
        ],
        gaps: [{ id: "g1", at: gapAt, fragments: [{ change: "ch1", text: "deleted " }] }],
        me: { who: "bob" },
        selected: null,
      }),
    ],
  });
  await settle();

  const first = paperWith("First paragraph");
  const second = paperWith("Second paragraph");
  const away = {
    rendered,
    commentText: first?.querySelector(".cm-comment-mark-highlight[data-comment-id='c1']")?.textContent ?? null,
    commentInEmphasis: Boolean(first?.querySelector("em .cm-comment-mark-highlight, .cm-comment-mark-highlight em")),
    commentStyle: first?.querySelector(".cm-comment-mark-highlight")?.getAttribute("style") ?? null,
    changeText: second?.querySelector(".change-added[data-change='ch1']")?.textContent ?? null,
    removedText: second?.querySelector("del.change-removed[data-change='ch1']")?.textContent ?? null,
    firstText: first?.textContent ?? null,
    docUnchanged: view.state.doc.toString() === source,
  };

  view.dispatch({ selection: { anchor: emphasisAt } });
  await settle();
  const urlInsertion = {
    text: Array.from(document.querySelectorAll(".cm-editor .cm-line"))
      .find((node) => node.textContent.includes("First paragraph"))
      ?.querySelector(".change-added[data-change='ch2']")?.textContent ?? null,
    strongMarker: Array.from(document.querySelectorAll(".cm-editor .cm-line"))
      .find((node) => node.textContent.includes("First paragraph"))
      ?.querySelector(".change-added[data-change='ch3']")?.textContent ?? null,
    sourceRetained: view.state.doc.toString() === source,
  };
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();

  // A click on the painted comment selects the comment, and the block stays drawn.
  const painted = paperWith("First paragraph").querySelector(".cm-comment-mark-highlight");
  const headBefore = view.state.selection.main.head;
  painted.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  painted.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
  await settle();
  const click = {
    selected: [...window.commentClicks],
    headKept: view.state.selection.main.head === headBefore,
    stillRendered: Boolean(paperWith("First paragraph")),
  };

  // A painted copy is repainted when the text under it changes: a word typed in the block of the
  // caret leaves the paintings in the other blocks alone.
  const before = second.querySelector(".change-added") ;
  view.dispatch({ changes: { from: source.length, insert: "!" } });
  await settle();
  const after = paperWith("Second paragraph")?.querySelector(".change-added[data-change='ch1']");
  const typing = { kept: Boolean(before && after), text: after?.textContent ?? null };
  view.dispatch({ changes: { from: source.length, to: source.length + 1 } });
  await settle();

  // A click on a word of a drawn block puts the caret on that word's source, not at the block's start.
  const word = paperWith("First paragraph");
  word.scrollIntoView({ block: "center" });
  const point = (() => {
    const walker = document.createTreeWalker(word, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf("paragraph");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + "paragraph".length);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
    return null;
  })();
  word.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: point?.x ?? 0, clientY: point?.y ?? 0 }));
  await settle();
  const wordClick = {
    head: view.state.selection.main.head,
    expected: source.indexOf("paragraph"),
  };

  // The caret enters the first block: its source shows the mark itself, and no painted copy remains there.
  view.dispatch({ selection: { anchor: emphasisAt } });
  await settle();
  const lines = Array.from(document.querySelectorAll(".cm-editor .cm-line"));
  const line = lines.find((node) => node.textContent.includes("First paragraph"));
  const sourceView = {
    firstIsSource: Boolean(line) && !paperWith("First paragraph"),
    mark: line?.querySelector(".cm-comment-mark")?.textContent ?? null,
    painted: line?.querySelectorAll("[data-lp-overlay]").length ?? -1,
    otherStillPainted: Boolean(paperWith("Second paragraph")?.querySelector("[data-lp-overlay]")),
  };

  // The caret leaves again: the block is drawn and painted anew.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const back = {
    commentText: paperWith("First paragraph")?.querySelector(".cm-comment-mark-highlight")?.textContent ?? null,
    marks: paperWith("First paragraph")?.querySelectorAll("[data-lp-overlay]").length ?? -1,
  };
  return { renderedMarkdown, away, click, typing, sourceView, back, wordClick, markdownViews, markdownEdit, editUsedActiveCaret, renderedSpacing, spacingAfter, yBeforeShort, shortParagraph, indentedParagraph, multilineLink, urlInsertion, mathAway, mathInside, mathPress };
}

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { setCommentMarks } from ${JSON.stringify(join(root, "web/src/lib/source-comment-marks.js"))};`,
  `import { setChangeMarks } from ${JSON.stringify(join(root, "web/src/lib/change-marks.js"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const samples = ${JSON.stringify({ paper: sample })};`,
  `globalThis.LIBREPAPER_MODULES = { markdown: "/wasm/${digest}/markdown.wasm" };`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `window.commentClicks = [];`,
  `const host = document.createElement("main");`,
  `host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";`,
  `document.body.append(host);`,
  `const session = joinSession({ send: () => {}, mayEdit: true });`,
  `const file = session.addText("readme.md", samples.paper);`,
  `createClassComponent({`,
  `  component: Editor,`,
  `  target: host,`,
  `  props: { session, format: "markdown", file, visual: true, paper: true, oncomment: (id) => window.commentClicks.push(id) },`,
  `});`,
  `await tick();`,
  `const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));`,
  `view.dispatch({ selection: { anchor: view.state.doc.length } });`,
  `window.overlayCheck = ${overlayCheck.toString()};`,
  `window.overlayCheckReady = true;`,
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
      lib: { entry, formats: ["es"], fileName: () => "paper-overlays-check.js", cssFileName: "paper-overlays-check" },
    },
  });

  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path === `/wasm/${digest}/markdown.wasm`) {
      response.setHeader("Content-Type", "application/wasm");
      response.end(markdownBytes);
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-overlays-check.css"><script type="module" src="/paper-overlays-check.js"></script></body>');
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
    ready = await evaluate("Boolean(window.overlayCheckReady && document.querySelector('.cm-editor'))");
    if (ready) break;
    await wait(100);
  }
  assert.equal(ready, true, "Editor did not mount in Chromium");

  const result = await evaluate("overlayCheck()");

  assert.ok(result.renderedMarkdown?.includes("important"));
  const syntax = {
    emphasis: "*emphasis*", strong: "**strong**", link: "[link](https://example.org/x)",
    codeword: "`codeword`", important: "[**important**](https://example.org/important)",
    outer: "*outer", inner: "**inner**",
  };
  assert.equal(result.markdownViews.length, Object.keys(syntax).length);
  for (const view of result.markdownViews) {
    assert.equal(view.sourcePreserved, true);
    for (const [word, marker] of Object.entries(syntax)) {
      assert.ok(view.sourceText.includes(word), word + " disappeared");
      const active = word === view.construct || (word === "outer" && view.construct === "inner");
      assert.equal(view.sourceText.includes(marker), active, word + " syntax with caret on " + view.construct);
    }
    if (view.construct !== "emphasis") assert.ok(view.emphasis.includes("emphasis"));
    if (view.construct !== "strong") assert.ok(view.strong.includes("strong"));
    if (view.construct !== "inner") assert.ok(view.strong.includes("inner"));
    if (view.construct !== "important") assert.ok(view.strong.includes("important") && view.links.includes("important"));
    if (view.construct !== "link") assert.ok(view.links.includes("link"));
    if (view.construct !== "codeword") assert.ok(view.code.includes("codeword"));
  }
  const outerView = result.markdownViews.find((view) => view.construct === "outer");
  assert.equal(outerView.activeStyles.strong.fontWeight, outerView.renderedStyles.strong.fontWeight, "strong styling changed when another construct was active");
  assert.equal(outerView.activeStyles.codeword.color, outerView.renderedStyles.codeword.color, "inline code color changed when another construct was active");
  assert.equal(outerView.activeStyles.link.color, outerView.renderedStyles.link.color, "link color changed when another construct was active");
  assert.equal(result.markdownEdit, true, "editing active Markdown did not preserve its source text");
  assert.equal(result.editUsedActiveCaret, true, "the edit did not start at the active caret");
  assert.ok(result.renderedSpacing !== null && result.spacingAfter !== null);
  assert.ok(Math.abs(result.renderedSpacing - result.spacingAfter) <= 1, "paragraph spacing changed after editing and restoring source");
  assert.equal(result.shortParagraph.active, true, "the one-character paragraph did not become active source");
  assert.equal(result.shortParagraph.endMarked, true, "the one-character paragraph has no paragraph-end marker");
  assert.ok(result.shortParagraph.nextY !== null && result.yBeforeShort !== null);
  assert.ok(Math.abs(result.shortParagraph.nextY - result.yBeforeShort) <= 1, "activating the one-character paragraph shifted the next paragraph");
  assert.equal(result.indentedParagraph.active, true, "the two-space indented paragraph did not become active source");
  assert.equal(result.indentedParagraph.endMarked, true, "the indented paragraph has no paragraph-end marker");
  assert.ok(result.multilineLink.sourceLine?.includes("title"), "the multiline link title's last line is not active source");
  assert.equal(result.multilineLink.sourceKeepsNewline, true, "the multiline link title lost its source line break");
  assert.ok(Math.abs(result.multilineLink.nextYAfter - result.multilineLink.nextYBefore - result.multilineLink.lineHeight) <= 1, "multiline source should add exactly one line");
  console.log("paper-overlays-browser: Markdown syntax follows the caret and edits preserve source");

  assert.ok(result.mathAway.widgets > 0, "inline math with the caret away was not drawn in the paragraph");
  assert.ok(Boolean(result.mathAway.lineText?.includes("The area is")), "the math paragraph line is missing");
  assert.equal(result.mathAway.lineText.includes("$\\pi"), false, "inline math with the caret away still shows its source");
  assert.ok(result.mathInside.lineText?.includes("$\\pi r^2$"), "inline math with the caret inside did not show its source");
  assert.equal(result.mathPress.katex, true, "inline math was not drawn by KaTeX within 5 s");
  assert.ok(result.mathPress.head >= result.mathPress.from && result.mathPress.head <= result.mathPress.to, "a press on inline math did not put the caret inside its source");
  console.log("paper-overlays-browser: inline math is drawn with the caret away, shows its source with the caret inside, and a press puts the caret in its source");

  assert.equal(result.away.rendered, true, "the paper view drew no rendered block");
  assert.equal(result.away.commentText, "emphasis", "the comment mark was not painted over the word it covers");
  assert.equal(result.away.commentInEmphasis, true, "the painted comment mark is not on the emphasised word");
  assert.match(result.away.commentStyle ?? "", /--comment-mark-color: #ffcc00/, "the painted comment mark lost its colour");
  console.log("paper-overlays-browser: a comment is painted over its words in a rendered block");

  assert.equal(result.away.changeText, "tracked insertion", "the tracked insertion was not painted over its words");
  assert.equal(result.away.removedText, "deleted ", "the text a change removed was not painted at its gap");
  assert.equal(result.urlInsertion.text, "example.org/x", "a tracked insertion in the URL disappeared while another construct in its paragraph was active");
  assert.equal(result.urlInsertion.strongMarker, "**", "a tracked insertion on the strong opening marker disappeared while another construct in its paragraph was active");
  assert.equal(result.urlInsertion.sourceRetained, true, "showing the URL insertion changed the source");
  assert.equal(result.away.docUnchanged, true, "painting changed the document");
  assert.equal(result.away.firstText.includes("*"), false, "the rendered block shows its markup");
  console.log("paper-overlays-browser: a tracked insertion and the removed text are painted");

  assert.deepEqual(result.click.selected, ["c1"], "a click on the painted comment did not select the comment");
  assert.equal(result.click.headKept, true, "a click on the painted comment moved the caret");
  assert.equal(result.click.stillRendered, true, "a click on the painted comment turned the block into source");
  console.log("paper-overlays-browser: a click on a painted comment selects it and keeps the block drawn");

  assert.equal(result.typing.kept, true, "the paintings in another block were lost when the caret's block was edited");
  assert.equal(result.typing.text, "tracked insertion");

  // A click in the middle of the word lands between two of its letters.
  assert.ok(
    result.wordClick.head > result.wordClick.expected && result.wordClick.head < result.wordClick.expected + "paragraph".length,
    `a click on a word of a rendered block did not put the caret in that word's source (head ${result.wordClick.head}, word at ${result.wordClick.expected})`,
  );
  console.log("paper-overlays-browser: a click on a rendered word puts the caret on its source");

  assert.equal(result.sourceView.firstIsSource, true, "the block holding the caret is not shown as source");
  assert.equal(result.sourceView.mark, "emphasis", "the source does not show the comment mark");
  assert.equal(result.sourceView.painted, 0, "the source line holds painted copies");
  assert.equal(result.sourceView.otherStillPainted, true, "the other block lost its paintings when the caret moved");
  assert.equal(result.back.commentText, "emphasis", "the block was not painted again after the caret left it");
  assert.equal(result.back.marks, 1, "the repainted block holds the wrong number of painted marks");
  console.log("paper-overlays-browser: the source shows the marks itself and a block is painted again when it is redrawn");

  assert.equal(errors.length, 0, ["Browser errors or exceptions during the paper overlays check:", ...errors].join("\n"));
  console.log("paper-overlays-browser: no browser errors or exceptions");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
