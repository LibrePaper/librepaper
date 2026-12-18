// A browser-level check for a Typst template in the paper view. A template's
// opening output (its title, authors and abstract) is drawn once, under the
// Preamble pill, and not around every block. The body's aligned content is
// drawn, and the caret in the preamble shows its source, which the header
// block stands in for.
//
// The Editor is mounted with `paper` and `visual` on a Typst file, with the real
// typst.wasm and typst-syntax.wasm served under digest-bearing URLs, which the
// renderer requires.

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
const temporary = mkdtempSync(join(tmpdir(), "librepaper-paper-typst-template-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const port = 19000 + Math.floor(Math.random() * 1000);
const typstWasm = process.env.LIBREPAPER_TYPST_WASM || join(root, "web/wasm/typst.wasm");
const typstBytes = readFileSync(typstWasm);
const typstDigest = createHash("sha256").update(typstBytes).digest("hex");
const typstSyntaxWasm = process.env.LIBREPAPER_TYPST_SYNTAX_WASM || join(root, "web/wasm/typst-syntax.wasm");
const typstSyntaxBytes = readFileSync(typstSyntaxWasm);
const typstSyntaxDigest = createHash("sha256").update(typstSyntaxBytes).digest("hex");

const sample = [
  "#let article(title: none, authors: (), abstract: none, body) = {",
  "  align(center, text(17pt, weight: \"bold\", title))",
  "  align(center, authors.join(\", \"))",
  "  block[*Abstract.* #abstract]",
  "  context [Heading count: #query(heading).len()]",
  "  body",
  "}",
  "#show: article.with(title: [A Typst Paper], authors: (\"Ada\", \"Grace\"), abstract: [Short abstract.])",
  "",
  "First paragraph.",
  "",
  "#v(0.5em)",
  "",
  "Some *bold words* and _italic words_ and `code` here.",
  "",
  "= A section",
  "",
  "#align(center)[Centred words.]",
  "",
  "Last paragraph.",
  "",
  "= Another section",
].join("\n");

// Runs in the page. It refers only to names the generated entry defines
// (view, tick), so its source is copied into the entry as it stands.
async function templateCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const settle = async () => {
    await tick();
    await wait(300);
  };
  const poll = async (test) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (test()) return true;
      await wait(100);
    }
    return false;
  };
  const editor = view.dom;
  const lineTexts = () => Array.from(editor.querySelectorAll(".cm-line")).map((node) => node.textContent);
  const drawnBlock = () => editor.querySelector(".cm-lp-paper header.title-block");
  const count = (text, part) => text.split(part).length - 1;
  const papers = () => Array.from(editor.querySelectorAll(".cm-lp-paper"));
  const hasHeader = (node) => Boolean(node.querySelector("header.title-block"));

  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const drawn = await poll(drawnBlock);
  const source = editor.querySelector(".cm-content").textContent;
  const first = papers().find((node) => node.textContent.includes("First paragraph.") && !hasHeader(node));
  const heading = papers().find((node) => node.querySelector("h2"));
  const centredPaper = papers().find((node) => node.textContent.includes("Centred words.") && !hasHeader(node));
  const away = {
    headerText: editor.querySelector(".cm-lp-paper header.title-block")?.textContent ?? null,
    pills: editor.querySelectorAll(".cm-lp-paper-header .cm-lp-fold-preamble").length,
    pillDetail: editor.querySelector(".cm-lp-paper-header .cm-lp-fold-detail")?.textContent ?? null,
    loosePills: Array.from(editor.querySelectorAll(".cm-lp-fold-preamble")).filter((node) => !node.closest(".cm-lp-paper-header")).length,
    abstracts: count(source, "Short abstract."),
    titles: count(source, "A Typst Paper"),
    first: first ? first.textContent.trim() : null,
    heading: heading ? heading.textContent.trim() : null,
    centred: centredPaper ? centredPaper.querySelector("div")?.getAttribute("style") ?? null : null,
    ruleShown: lineTexts().some((text) => text.includes("#show: article.with")),
  };

  // The caret moves into the preamble: its source shows, and the header block is gone.
  view.dispatch({ selection: { anchor: 3 } });
  await settle();
  const insideLines = lineTexts();
  const inside = {
    sourceShown: insideLines.some((text) => text.includes("#show: article.with")) && insideLines.some((text) => text.includes("#let article(")),
    headerGone: !drawnBlock(),
  };

  // The caret goes back to the end: the header block is drawn again.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();
  const back = { redrawn: Boolean(drawnBlock()) };

  const layoutFrom = view.state.doc.toString().indexOf("#v(0.5em)");
  const layoutLine = () => Array.from(editor.querySelectorAll(".cm-content .cm-line"))
    .find((node) => node.textContent.trim() === "#v(0.5em)") ?? null;
  const inactiveHeight = layoutLine()?.getBoundingClientRect().height ?? null;
  view.dispatch({ selection: { anchor: layoutFrom + 3 } });
  await settle();
  const activeLayout = {
    source: layoutLine()?.textContent.trim() ?? null,
    height: layoutLine()?.getBoundingClientRect().height ?? 0,
  };
  const headingCount = papers().map((node) => node.textContent).find((value) => value.includes("Heading count:")) ?? "";
  const contextState = () => {
    const rendered = papers().map((node) => node.textContent).join("\n");
    return {
      headingCount: rendered.match(/Heading count:\s*\d+/)?.[0] ?? "",
      titleCount: count(rendered, "A Typst Paper"),
    };
  };
  const firstFrom = view.state.doc.toString().indexOf("First paragraph.");
  view.dispatch({
    changes: { from: firstFrom, to: firstFrom, insert: "Edited " },
    selection: { anchor: firstFrom + "Edited ".length },
    userEvent: "input.type",
  });
  const contextImmediately = contextState();
  await wait(600);
  await settle();
  const contextSettled = contextState();
  view.dispatch({
    changes: { from: firstFrom, to: firstFrom + "Edited ".length },
    selection: { anchor: firstFrom },
    userEvent: "input.type",
  });

  return {
    drawn: Boolean(drawn), away, inside, back, layout: { inactiveHeight, ...activeLayout }, headingCount,
    contextImmediately, contextSettled,
  };
}

// Runs in the page. It refers only to names the generated entry defines
// (view, tick), so its source is copied into the entry as it stands.
async function inlineCheck() {
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const settle = async () => {
    await tick();
    await wait(300);
  };
  const poll = async (test) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (test()) return true;
      await wait(100);
    }
    return false;
  };
  const editor = view.dom;
  const source = view.state.doc.toString();
  const paragraphLine = () => Array.from(editor.querySelectorAll(".cm-content .cm-line"))
    .find((node) => node.textContent.includes("bold words")) ?? null;
  const styled = (line, kind) => Array.from(line?.querySelectorAll(".cm-lp-paper-" + kind) ?? [], (node) => node.innerText);

  // The caret sits two letters into "Some", away from every marker. Typst's syntax loads asynchronously, so the spans are waited for.
  view.dispatch({ selection: { anchor: source.indexOf("Some") + 2 } });
  await settle();
  await poll(() => styled(paragraphLine(), "strong").length > 0);
  const away = {
    visible: paragraphLine()?.innerText ?? null,
    strong: styled(paragraphLine(), "strong"),
    emphasis: styled(paragraphLine(), "emphasis"),
    code: styled(paragraphLine(), "inline-code"),
  };

  // The caret moves into "bold words": its markers show again, and the italic span keeps its class.
  view.dispatch({ selection: { anchor: source.indexOf("bold words") + 2 } });
  await settle();
  const inside = {
    visible: paragraphLine()?.innerText ?? null,
    emphasis: styled(paragraphLine(), "emphasis"),
  };
  return { away, inside };
}

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/tests/helpers/paper-editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const sample = ${JSON.stringify(sample)};`,
  `globalThis.LIBREPAPER_MODULES = { typst: "/wasm/${typstDigest}/typst.wasm", "typst-syntax": "/wasm/${typstSyntaxDigest}/typst-syntax.wasm" };`,
  `document.documentElement.dataset.theme = "librepaper";`,
  `document.documentElement.dataset.palette = "librepaper";`,
  `document.documentElement.dataset.mode = "light";`,
  `const host = document.createElement("main");`,
  `host.id = "typst-host";`,
  `host.style.cssText = "height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden;";`,
  `document.body.append(host);`,
  `const session = joinSession({ send: () => {}, mayEdit: true });`,
  `const file = session.addText("paper.typ", sample);`,
  `createClassComponent({`,
  `  component: Editor,`,
  `  target: host,`,
  `  props: { session, format: "typst", file, keys: "vim", visual: true, paper: true },`,
  `});`,
  `await tick();`,
  `const view = EditorView.findFromDOM(document.querySelector("#typst-host .cm-editor"));`,
  `window.view = view;`,
  `view.dispatch({ selection: { anchor: view.state.doc.length } });`,
  `window.templateCheck = ${templateCheck.toString()};`,
  `window.inlineCheck = ${inlineCheck.toString()};`,
  `window.templateCheckReady = true;`,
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
      lib: { entry, formats: ["es"], fileName: () => "paper-typst-template-check.js", cssFileName: "paper-typst-template-check" },
    },
  });

  const modules = {
    [`/wasm/${typstDigest}/typst.wasm`]: typstBytes,
    [`/wasm/${typstSyntaxDigest}/typst-syntax.wasm`]: typstSyntaxBytes,
  };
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
    response.end('<!doctype html><body><link rel="stylesheet" href="/paper-typst-template-check.css"><script type="module" src="/paper-typst-template-check.js"></script></body>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local paper typst template server did not start");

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
  const click = async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await wait(200);
  };
  const key = async (name) => {
    const code = name === "Enter" ? 13 : 27;
    const text = name === "Enter" ? "\r" : undefined;
    const params = { key: name, code: name, windowsVirtualKeyCode: code };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...params });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    await wait(150);
  };

  await send("Runtime.enable");
  await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    ready = await evaluate("Boolean(window.templateCheckReady && document.querySelector('#typst-host .cm-editor'))");
    if (ready) break;
    await wait(100);
  }
  assert.equal(ready, true, "The Editor did not mount in Chromium");

  const result = await evaluate("templateCheck()");
  // The inline markup of a body paragraph, checked after the template checks.
  const inline = await evaluate("inlineCheck()");

  // A Vim k from a rendered heading after a blank separator enters the preceding
  // visible paragraph. It must not jump to a heading in the preamble or doc start.
  await evaluate(`(() => {
    const text = window.view.state.doc.toString();
    window.view.dispatch({ selection: { anchor: text.indexOf("= A section") + 2 } });
    window.view.focus();
  })()`);
  await wait(500);
  for (const [type, key, code, windowsVirtualKeyCode] of [
    ["rawKeyDown", "k", "KeyK", 75],
    ["keyUp", "k", "KeyK", 75],
  ]) await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode });
  await wait(250);
  const vimKLine = await evaluate(`window.view.state.doc.lineAt(window.view.state.selection.main.head).text`);
  assert.ok(vimKLine.includes("Some *bold words*"), `Vim k from a section heading jumped to the wrong line: ${JSON.stringify(vimKLine)}`);
  console.log("paper-typst-template-browser: Vim k from a heading crosses its blank separator to the previous body block");

  assert.equal(result.drawn, true, "the paper view drew no title block for the template's header");
  console.log("paper-typst-template-browser: the template's header is drawn as a title block");

  for (const part of ["A Typst Paper", "Ada, Grace", "Short abstract."]) {
    assert.ok(result.away.headerText?.includes(part), `the title block does not show "${part}"`);
  }
  assert.equal(result.away.pills, 1, "the header is not drawn under exactly one Preamble pill");
  assert.equal(result.away.loosePills, 0, "a Preamble pill is drawn outside the header");
  assert.equal(result.away.pillDetail, "#let · #show", "the Preamble pill does not name the preamble's other lines");
  assert.equal(result.away.ruleShown, false, "the template's rule shows while the caret is away from the preamble");
  console.log("paper-typst-template-browser: the header is drawn under one Preamble pill, and its source stays hidden");

  assert.equal(result.away.abstracts, 1, "the template's output is repeated around the blocks (abstract)");
  assert.equal(result.away.titles, 1, "the template's output is repeated around the blocks (title)");
  console.log("paper-typst-template-browser: the template's output is drawn once, not around every block");

  assert.equal(result.away.first, "First paragraph.", "the first paragraph is not drawn as its block");
  assert.equal(result.away.heading, "A section", "the section heading is not drawn as its block");
  assert.match(result.headingCount, /Heading count:\s*2/, `the template query did not see both document headings: ${result.headingCount}`);
  assert.ok(result.layout.inactiveHeight < 1, `inactive #v line did not collapse: ${result.layout.inactiveHeight}`);
  assert.equal(result.layout.source, "#v(0.5em)", "the selected #v line did not reveal its source");
  assert.ok(result.layout.height > 1, `selected #v line did not expand for editing: ${result.layout.height}`);
  for (const [when, context] of [["immediately", result.contextImmediately], ["after rendering", result.contextSettled]]) {
    assert.match(context.headingCount, /Heading count:\s*2/, `typing changed the whole-document heading query ${when}: ${context.headingCount}`);
    assert.equal(context.titleCount, 1, `typing duplicated the template title ${when}`);
  }
  assert.match(result.away.centred ?? "", /text-align: center/, "the aligned content is not drawn centred");
  console.log("paper-typst-template-browser: the body blocks are drawn, and aligned content is drawn");

  assert.equal(result.inside.sourceShown, true, "the caret in the preamble does not show its source lines");
  assert.equal(result.inside.headerGone, true, "the title block is still drawn while the caret is in the preamble");
  assert.equal(result.back.redrawn, true, "the title block was not drawn again after the caret left the preamble");
  console.log("paper-typst-template-browser: the caret in the preamble shows its source, and the header is drawn again when it leaves");

  // Typst inline markup in a body paragraph: the markers of the caret paragraph are hidden, except the one the caret touches.
  assert.ok(inline.away.strong.includes("bold words"), "typst: the bold span has no strong class with the caret away from it");
  assert.ok(inline.away.emphasis.includes("italic words"), "typst: the italic span has no emphasis class with the caret away from it");
  assert.ok(inline.away.code.includes("code"), "typst: the raw span has no inline-code class with the caret away from it");
  assert.equal(inline.away.visible.includes("*bold"), false, "typst: the bold marker is visible with the caret away from it");
  assert.equal(inline.away.visible.includes("_italic"), false, "typst: the italic marker is visible with the caret away from it");
  assert.ok(inline.inside.visible.includes("*bold words*"), "typst: the caret in bold does not show the bold markers");
  assert.ok(inline.inside.emphasis.includes("italic words"), "typst: the italic span lost its class while the caret was in the bold span");
  console.log("paper-typst-template-browser: typst: inline markup in a paragraph hides its markers, and the caret shows them again");

  const displayMathSource = [
    "Before display math.",
    "$",
    "x + y",
    "$ <eq-one>",
    "Between display formulas.",
    "",
    "$",
    "a &= b " + "\\",
    "c &= d",
    "$",
    "",
    "Inline $p+q$ stays with prose.",
    "",
    "After display math.",
    "",
    "",
  ].join("\n");
  await evaluate(`(() => { const text = ${JSON.stringify(displayMathSource)}; window.view.dispatch({ changes: { from: 0, to: window.view.state.doc.length, insert: text }, selection: { anchor: text.length - 1 } }); window.view.focus(); })()`);
  await wait(1800);
  const mathObjects = await evaluate(`document.querySelectorAll('[data-lp-object-kind="math"]').length`);
  assert.equal(mathObjects, 2, "Typst standalone display formulas were not rendered as two math objects");
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll('[data-lp-object-kind="math"]')].some(node => node.textContent.includes("Inline")))`), false,
    "Typst inline math was promoted to a standalone display object");
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some(node => node.textContent.includes("Inline") && node.querySelector("math") && node.textContent.includes("stays with prose")))`), true,
    "Typst inline math prose was not rendered");
  assert.equal(await evaluate(`document.querySelectorAll('[data-lp-object-kind="math"]')[1]?.querySelectorAll("mtr").length ?? 0`), 2,
    "Typst aligned display math did not render as two MathML rows");
  for (const [index, exactSource] of [
    [0, "$\nx + y\n$ <eq-one>"],
    [1, "$\na &= b \\\nc &= d\n$"],
  ]) {
    const point = await evaluate(`(() => { const node = document.querySelectorAll('[data-lp-object-kind="math"]')[${index}]; if (!node) return null; node.scrollIntoView({block:"center"}); const rect = node.getBoundingClientRect(); return {x:Math.round(rect.left + rect.width / 2), y:Math.round(rect.top + rect.height / 2)}; })()`);
    assert.ok(point, `Typst display math ${index + 1} has no visible position`);
    await click(point.x, point.y);
    await key("Enter");
    assert.equal(await evaluate(`document.querySelector("textarea[data-lp-object-source]")?.value ?? null`), exactSource,
      `Typst display math ${index + 1} overlay did not show its exact source`);
    await key("Escape");
  }
  assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some(node => node.textContent.includes("Before display math.")))`),
    "Typst prose before display math disappeared");
  assert.ok(await evaluate(`Boolean([...document.querySelectorAll(".cm-lp-paper")].some(node => node.textContent.includes("After display math.")))`),
    "Typst prose after display math disappeared");
  console.log("paper-typst-template-browser: standalone single-line and aligned math open exact source while inline math stays in prose");

  assert.equal(errors.length, 0, ["Browser errors or exceptions during the paper Typst template check:", ...errors].join("\n"));
  console.log("paper-typst-template-browser: no browser errors or exceptions");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
