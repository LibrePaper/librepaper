// Browser acceptance for the document outline.
//
// The Reader is real. Only its room and HTTP shell are local test doubles: the
// room is backed by Loro, so file changes take the same path as a collaborator's
// update. The project opens on the first file by name, so the HTML file is named to sort first; it lets this check exercise Markdown,
// Quarto, Typst and LaTeX source files without requiring five compilers.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { contentType, loroAlias } from "../helpers/loro.mjs";
import { KATEX_DEFINE, serveKatex } from "../helpers/katex.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-outline-browser-"));
const entry = join(temp, "entry.js");
const syntaxWasm = process.env.LIBREPAPER_TYPST_SYNTAX_WASM || join(root, "web/wasm/typst-syntax.wasm");
const room = join(temp, "room.js");
const out = join(temp, "build");

// A deliberately long preamble makes a jump observable in both the editor's
// caret line and its own scroll container. Each syntax has a top-level heading,
// a child heading, and a later top-level heading to exercise active-heading
// resets as well as parsing.
writeFileSync(room, `
import { LoroDoc, LoroText } from "loro-crdt";
const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const rooms = new Map();

const long = (lines, body) => [...Array.from({length: 55}, (_, i) => "preamble line " + i), ...lines, body].join("\\n");
const initial = {
  "a-main.html": ["<!doctype html>", "<html><body>", ...Array.from({length: 55}, (_, i) => "<!-- preamble " + i + " -->"), "<h1>HTML heading</h1>", "<h2>HTML child</h2>", "<h1>HTML next</h1>", "<p>Rendered main document.</p>", "</body></html>"].join("\\n"),
  "notes.md": long(["# Markdown heading", "", "## Markdown subsection", "", "# Markdown next"], "Markdown source."),
  "chapter.qmd": long(["# Quarto heading", "", "## Quarto subsection", "", "# Quarto next"], "Quarto source."),
  "paper.typ": long(["= Typst heading", "", "== Typst subsection", "", "= Typst next"], "Typst source."),
  "paper.tex": long(["\\\\section{LaTeX heading}", "", "\\\\subsection{LaTeX subsection}", "", "\\\\section{LaTeX next}"], "LaTeX source."),
  "refs.bib": "@article{one, title={No outline here}}",
};

function makeRoom(slug) {
  const doc = new LoroDoc();
  const files = doc.getMap("files");
  const paths = doc.getMap("paths");
  for (const [path, value] of Object.entries(initial)) {
    const id = path === "a-main.html" ? "main" : path;
    const text = new LoroText();
    text.insert(0, value);
    files.setContainer(id, text);
    paths.set(id, path);
  }
  doc.commit();
  return { doc, files, paths };
}

function bytes(update) { return new Uint8Array(update); }
function installRoom(slug, callbacks) {
  let current = rooms.get(slug);
  if (!current) {
    current = makeRoom(slug);
    rooms.set(slug, current);
  }
  current.callback = callbacks.onMessage;
  return current;
}

export function openRoom(slug, {onMessage, onConnected}) {
  const room = installRoom(slug, {onMessage});
  window.roomSent = [];
  window.roomControl = {
    remoteAppend(path, value) {
      const id = [...room.paths.entries()].find(([, name]) => name === path)?.[0];
      const text = id && room.files.get(id);
      if (text?.kind?.() !== "Text") throw new Error("missing room file " + path);
      text.insert(text.length, "\\n\\n" + value);
      room.doc.commit();
    },
    snapshot(path) {
      const id = [...room.paths.entries()].find(([, name]) => name === path)?.[0];
      return id ? room.files.get(id)?.toString() || "" : "";
    },
  };
  const updateSub = room.doc.subscribeLocalUpdates((update) => {
    room.callback?.({type: "doc-update", update: encode(update)});
  });
  queueMicrotask(() => onConnected(true));
  return {
    send(message) {
      window.roomSent.push(message);
      if (message.type === "doc-open") {
        queueMicrotask(() => onMessage({type: "doc-state", protocol: "librepaper.room.v3",
          vector: encode(room.doc.oplogVersion().encode()), durableVector: encode(room.doc.oplogVersion().encode()), updates: [encode(room.doc.export({ mode: "update" }))]}));
      } else if (message.type === "doc-update") {
        room.doc.import(bytes(decode(message.update)));
        // Sec 6.1: doc-ack carries upTo, not seq; coverage is gone.
        queueMicrotask(() => onMessage({type: "doc-ack", upTo: message.seq}));
      }
      return {ok: true};
    },
    sendLive(message) { window.roomSent.push(message); return {ok: true}; },
    close() { updateSub?.(); },
  };
}
`);

writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};
window.editorState = () => {
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor'));
  return { text: view.state.doc.toString(), caret: view.state.selection.main.head };
};
window.testErrors = [];
window.resizeNotifications = 0;
window.addEventListener('error', event => {
  // Pane changes can defer a ResizeObserver delivery to the next paint.
  // Check below that these notifications stop once the layout settles.
  if (event.message === 'ResizeObserver loop completed with undelivered notifications.') window.resizeNotifications++;
  else window.testErrors.push(event.message);
});
window.addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
globalThis.WebSocket = class {
  constructor(url) {
    if (!String(url).includes('/chat/')) throw new Error('Unexpected socket: ' + url);
    queueMicrotask(() => this.onopen?.());
  }
  send(raw) {
    if (JSON.parse(raw).type === 'join') queueMicrotask(() => this.onmessage?.({data:JSON.stringify({type:'ready',agent:true})}));
  }
  close() { this.onclose?.(); }
};
// Typst outlines read typst-syntax.wasm's tree, so the page offers the module
// and lets its request through to the test server.
globalThis.LIBREPAPER_MODULES = { "typst-syntax": "/typst-syntax.wasm" };
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url) => {
  const path = String(url);
  if (path.endsWith('/typst-syntax.wasm')) return realFetch(url);
  if (path.endsWith('/me')) return Response.json({name:'Outline tester',providers:[]});
  if (path.endsWith('/config')) return Response.json({text_extensions:['.html','.md','.qmd','.typ','.tex','.bib'],asset_extensions:[],max_path:200});
  const documentMatch = path.match(/\\/api\\/documents\\/([^/]+)$/);
  if (documentMatch) return Response.json({title:'Outline browser',created_at:'outline-test',role:'editor',source_format:'html',docs_origin:location.origin,can_moderate:true,can_see_sharing:true,renderers:['markdown']});
  if (path.endsWith('/frame')) return Response.json({token:'outline-frame',until:9999999999});
  if (path.endsWith('/chat')) return Response.json({id:'outline-chat',token:'private'});
  if (path.includes('/comments')) return Response.json({comments:[]});
  return new Response('', {status:404});
};
const { default: Reader } = await import(${JSON.stringify(join(root, "web/src/components/Reader.svelte"))});
const { mount } = await import(${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))});
mount(Reader, {target:document.body});
`);

let httpServer;
let tab;
try {
  await build({
    configFile: false, define: KATEX_DEFINE,
    root: join(root, "web"),
    resolve: { alias: loroAlias },
    plugins: [
      tailwindcss(),
      svelte(),
      { name: "mock-room", enforce: "pre", resolveId(id) {
        if (id === "../lib/room.js" || id === "../room.js" || id.endsWith("/src/lib/room.js")) return room;
      } },
    ],
    build: {outDir: out, emptyOutDir: true, lib: {entry, formats: ["es"], fileName: () => "check.js"}},
    logLevel: "error",
  });
  httpServer = createServer((request, response) => {
    if (serveKatex(request, response)) return;
    if (request.url === "/typst-syntax.wasm") {
      response.setHeader("content-type", "application/wasm");
      response.end(readFileSync(syntaxWasm));
      return;
    }
    if (request.url?.startsWith("/docs/")) {
      response.setHeader("content-type", "text/html");
      response.end('<!doctype html><html data-theme="librepaper"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/librepaper-web.css"></head><body><script type="module" src="/check.js"></script></body></html>');
      return;
    }
    if (request.url?.startsWith("/raw/")) {
      response.setHeader("content-type", "text/html");
      response.end('<!doctype html><html><body><h1>Rendered document</h1><p>Outline browser frame.</p></body></html>');
      return;
    }
    const file = join(out, request.url?.split("?")[0].slice(1) || "");
    try {
      response.setHeader("content-type", contentType(file));
      response.end(readFileSync(file));
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  const port = httpServer.address().port;
  tab = await browser("chromium", join(temp, "profile"), 20000 + Math.floor(Math.random() * 1000));
  const url = `http://127.0.0.1:${port}/docs/outline`;
  await tab.resize(1280, 900);
  await tab.navigate(url);

  const flush = () => tab.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const visible = (selector) => tab.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return Boolean(node?.getClientRects().length && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden'); })()`);
  const click = async (selector) => { await tab.evaluate(`(() => { const node=document.querySelector(${JSON.stringify(selector)}); node?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse'})); node?.click(); })()`); await flush(); };
  const mobileNav = async (label) => {
    const id = ({Files:'files',Outline:'outline',Agent:'agent',Collaboration:'collaboration',Changes:'changes',Share:'share',Diagnostics:'diagnostics',History:'history'})[label];
    // A panel is left through the header's Back before another is chosen.
    if (await visible('nav.phone-shell button[aria-label="Back"]')) await click('nav.phone-shell button[aria-label="Back"]');
    if (id === 'files') return click('.mobile-tab-bar [data-destination="files"]');
    await click('.mobile-more-trigger');
    await until('More sheet', () => tab.evaluate('Boolean(document.querySelector(".mobile-sheet")?.getClientRects().length)'), 3000);
    await click(`.mobile-sheet [data-row="${id}"]`);
    await until('More sheet closed', () => tab.evaluate('!document.querySelector(".mobile-sheet")?.getClientRects().length'), 3000);
  };
  const waitOutline = async () => until("document outline", () => tab.evaluate("Boolean(document.querySelector('.outline'))"), 10000);
  const waitHeading = async (title) => until(`outline heading ${title}`, () => tab.evaluate(`Boolean([...document.querySelectorAll('.outline .outline-heading')].find(node => node.textContent.trim().includes(${JSON.stringify(title)})))`), 5000);
  const openOutline = async () => {
    if (await visible('.outline')) return;
    const desktop = await visible('.sidebar-activity [aria-label="Outline"]');
    if (desktop) await click('.sidebar-activity [aria-label="Outline"]');
    else await mobileNav('Outline');
    await waitOutline();
  };
  const openFiles = async () => {
    const desktop = await visible('.sidebar-activity [aria-label="Files"]');
    if (desktop) await click('.sidebar-activity [aria-label="Files"]');
    else await mobileNav('Files');
  };
  const openFile = async (path) => {
    await openFiles();
    await until(`file ${path}`, () => tab.evaluate(`Boolean(document.querySelector('.explorer-row[data-tip=${JSON.stringify(path)}]'))`), 5000);
    await click(`.explorer-row[data-tip=${JSON.stringify(path)}]`);
    const marker = {"a-main.html":"HTML", "notes.md":"Markdown", "chapter.qmd":"Quarto", "paper.typ":"Typst", "paper.tex":"LaTeX", "refs.bib":"No outline here"}[path];
    await until(`source ${path}`, () => tab.evaluate(`window.editorState().text.includes(${JSON.stringify(marker)})`), 5000);
  };
  const clickHeading = async (title) => {
    await waitHeading(title);
    await tab.evaluate(`[...document.querySelectorAll('.outline .outline-heading')].find(node => node.textContent.trim().includes(${JSON.stringify(title)})).click()`);
    await until(`active heading ${title}`, () => tab.evaluate(`(() => {
      const selected = document.querySelector('.outline .outline-heading[aria-current="location"]');
      const active = document.querySelector('.cm-activeLine');
      return selected?.textContent.trim().includes(${JSON.stringify(title)}) && active?.textContent.includes(${JSON.stringify(title)});
    })()`), 5000);
    // The active line lights up before the editor has finished scrolling to
    // it: CodeMirror applies the scroll on its next measure cycle, which on a
    // busy machine is a few frames after the line is marked. Wait until the
    // line is actually in the scrollport; adjacent headings can need no scroll
    // at all, while an absolute scrollTop threshold may already be satisfied.
    await until(`heading ${title} scrolls the source`, async () => {
      return tab.evaluate(`(() => {
        const scroller = document.querySelector('.cm-scroller');
        const active = document.querySelector('.cm-activeLine');
        if (!scroller || !active) return false;
        const viewport = scroller.getBoundingClientRect();
        const line = active.getBoundingClientRect();
        return line.top >= viewport.top && line.bottom <= viewport.bottom;
      })()`);
    }, 5000);
    assert.equal(await tab.evaluate("document.activeElement?.closest('.cm-editor') !== null"), true, `heading ${title} focuses source`);
  };

  await until("Reader source", () => tab.evaluate("Boolean(document.querySelector('.cm-editor'))"), 10000);
  await openOutline();
  assert.equal(await tab.evaluate("document.querySelector('.outline')?.getAttribute('aria-label')"), "Document outline");
  assert.ok(await tab.evaluate("document.querySelector('.sidebar-activity [aria-label=Outline]')?.getAttribute('aria-label')"), "outline rail has an accessible label");
  assert.equal(await tab.evaluate("document.querySelector('.sidebar-activity [aria-label=Outline]').getAttribute('aria-pressed')"), "true");
  await tab.evaluate("document.querySelector('.sidebar-activity [aria-label=Outline]').focus()");
  await until("Outline tooltip", () => tab.evaluate("[...document.querySelectorAll('[role=tooltip]')].some(node => node.textContent.trim() === 'Outline' && node.getClientRects().length)"), 5000);
  await clickHeading("HTML heading");

  const toggleFor = (title) => `button.outline-collapse[aria-label=${JSON.stringify(title)}]`;
  const headingVisible = (title) => tab.evaluate(`[...document.querySelectorAll('.outline .outline-title')].some(node => node.textContent.trim() === ${JSON.stringify(title)})`);

  // Every supported source syntax gets the same user-visible jump behavior.
  for (const [path, title, child, next] of [
    ["notes.md", "Markdown heading", "Markdown subsection", "Markdown next"],
    ["chapter.qmd", "Quarto heading", "Quarto subsection", "Quarto next"],
    ["paper.typ", "Typst heading", "Typst subsection", "Typst next"],
    ["paper.tex", "LaTeX heading", "LaTeX subsection", "LaTeX next"],
  ]) {
    await openFile(path);
    await openOutline();
    await clickHeading(title);
    await clickHeading(child);
    assert.equal(await tab.evaluate(`document.querySelector('.outline .outline-heading[aria-current="location"] .outline-title')?.textContent.trim()`), child);
    await clickHeading(next);
    assert.equal(await tab.evaluate(`document.querySelector('.outline .outline-heading[aria-current="location"] .outline-title')?.textContent.trim()`), next, "active heading follows the next top-level heading");
    await until("the previous section collapses", async () => !(await headingVisible(child)), 5000);
    if (path === "notes.md") {
      const toggle = toggleFor(title);
      assert.equal(await tab.evaluate(`document.querySelector(${JSON.stringify(toggle)}).getAttribute("aria-expanded")`), "false");
      await click(toggle);
      await until("a manual toggle opens an inactive section", () => headingVisible(child), 5000);
      await clickHeading(child);
      await click(toggle);
      await until("a manual toggle closes the active section", async () => !(await headingVisible(child)), 5000);
      await click(toggle);
      await until("the active section can be reopened", () => headingVisible(child), 5000);
    }
  }

  // Empty and unsupported files do not inherit headings from the previous file.
  await openFile("refs.bib");
  await openOutline();
  assert.equal(await tab.evaluate("document.querySelectorAll('.outline .outline-heading').length"), 0, "unsupported files have no outline entries");

  await openFile("notes.md");
  await openOutline();
  // Each heading's section count sits beside its title. A heading and its
  // line are two words, so each new section counts two.
  const countOf = (title) => tab.evaluate(`(() => {
    const row = [...document.querySelectorAll('.outline .outline-heading')].find(node => node.querySelector('.outline-title')?.textContent.trim() === ${JSON.stringify(title)});
    return row?.querySelector('.outline-count')?.textContent.trim() ?? "";
  })()`);
  await tab.evaluate("window.roomControl.remoteAppend('notes.md', '# Remote heading')");
  await until("remote outline update", () => tab.evaluate("[...document.querySelectorAll('.outline .outline-heading')].some(node => node.textContent.includes('Remote heading'))"), 5000);
  await until("remote section count", async () => (await countOf("Remote heading")) === "2", 5000);
  await tab.insert("\n\n# Local heading\n");
  await until("local outline update", () => tab.evaluate("[...document.querySelectorAll('.outline .outline-heading')].some(node => node.textContent.includes('Local heading'))"), 5000);
  await until("local section count", async () => Number(await countOf("Local heading")) > 0, 5000);
  assert.equal(await tab.evaluate("window.roomSent.some(message => message.type === 'doc-update')"), true, "local edits go out on the shared document");
  assert.match(await tab.evaluate("window.roomControl.snapshot('notes.md')"), /Local heading/);
  if (process.env.OUTLINE_SCREENSHOT) {
    const screenshot = await tab.command("Page.captureScreenshot", {format: "png"});
    writeFileSync(process.env.OUTLINE_SCREENSHOT, Buffer.from(screenshot.data, "base64"));
  }

  // A section moves with Alt+ArrowUp as one edit: the heading keeps focus at
  // its new place, and one undo puts the text back.
  await openFile("chapter.qmd");
  await openOutline();
  await waitHeading("Quarto next");
  const quartoBefore = await tab.evaluate("window.editorState().text");
  const rowSelector = (title) => `[...document.querySelectorAll('.outline .outline-heading')].find(node => node.querySelector('.outline-title')?.textContent.trim() === ${JSON.stringify(title)})`;
  assert.equal(await tab.evaluate(`${rowSelector("Quarto next")}.getAttribute('draggable')`), "true", "Quarto headings can be dragged");
  await tab.evaluate(`${rowSelector("Quarto next")}.focus()`);
  const key = async (key, code, keyCode, modifiers) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await tab.command("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
    }
  };
  await key("ArrowUp", "ArrowUp", 38, 1);
  // A moved Markdown section gets a blank line on both sides.
  const movedUp = quartoBefore.replace("# Quarto heading\n\n## Quarto subsection\n\n# Quarto next\nQuarto source.", "\n# Quarto next\nQuarto source.\n\n# Quarto heading\n\n## Quarto subsection\n\n");
  // Moving the first section down or to the end of this file gives the same text.
  const movedDown = quartoBefore.replace("# Quarto heading\n\n## Quarto subsection\n\n# Quarto next\nQuarto source.", "\n# Quarto next\nQuarto source.\n\n# Quarto heading\n\n## Quarto subsection\n\n");
  await until("Alt+ArrowUp moves the section", async () => (await tab.evaluate("window.editorState().text")) === movedUp, 5000);
  await until("the moved heading keeps focus", () => tab.evaluate("document.activeElement?.querySelector?.('.outline-title')?.textContent.trim() === 'Quarto next'"), 5000);
  await tab.evaluate("document.querySelector('.cm-content').focus()");
  await key("z", "KeyZ", 90, 2);
  await until("one undo restores the section order", async () => (await tab.evaluate("window.editorState().text")) === quartoBefore, 5000);

  // Alt+ArrowDown lands the heading on an offset with no row before the move,
  // so focus must follow it once the outline refreshes.
  await until("the outline follows the undo", () => tab.evaluate("document.querySelector('.outline .outline-heading .outline-title')?.textContent.trim() === 'Quarto heading'"), 5000);
  await tab.evaluate(`${rowSelector("Quarto heading")}.focus()`);
  await key("ArrowDown", "ArrowDown", 40, 1);
  await until("Alt+ArrowDown moves the section down", async () => (await tab.evaluate("window.editorState().text")) === movedDown, 5000);
  await until("the moved heading keeps focus after the refresh", () => tab.evaluate("document.activeElement?.querySelector?.('.outline-title')?.textContent.trim() === 'Quarto heading'"), 5000);
  assert.match(await tab.evaluate("window.editorState().text"), /# Quarto next[\s\S]*# Quarto heading/, "the moved section sits after the next heading");
  await tab.evaluate("document.querySelector('.cm-content').focus()");
  await key("z", "KeyZ", 90, 2);
  await until("one more undo restores the original text", async () => (await tab.evaluate("window.editorState().text")) === quartoBefore, 5000);
  await until("the outline follows the second undo", () => tab.evaluate("document.querySelector('.outline .outline-heading .outline-title')?.textContent.trim() === 'Quarto heading'"), 5000);

  // Pin the section open before exercising drag-and-drop. The active cursor
  // can otherwise make the outline open it transiently and collapse it again
  // as focus moves between the source and outline controls.
  const quartoToggle = toggleFor("Quarto heading");
  await until("Quarto heading fold control", () => tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(quartoToggle)}))`), 5000);
  if (await tab.evaluate(`document.querySelector(${JSON.stringify(quartoToggle)}).getAttribute("aria-expanded") === "true"`)) {
    await click(quartoToggle);
    await until("Quarto section collapses", () => tab.evaluate(`document.querySelector(${JSON.stringify(quartoToggle)}).getAttribute("aria-expanded") === "false"`), 5000);
  }
  await click(quartoToggle);
  await until("Quarto section stays open", () => tab.evaluate(`document.querySelector(${JSON.stringify(quartoToggle)}).getAttribute("aria-expanded") === "true" && [...document.querySelectorAll('.outline .outline-title')].some(node => node.textContent.trim() === 'Quarto subsection')`), 5000);

  await clickHeading("Quarto heading");
  await waitHeading("Quarto subsection");

  // Dragging the first section onto the end zone moves it, subsection and all,
  // to the end of the file.
  await tab.evaluate(`(() => {
    const transfer = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    fire(${rowSelector("Quarto heading")}, "dragstart");
  })()`);
  await until("the end drop zone appears", () => tab.evaluate("Boolean(document.querySelector('.outline .outline-drop-end'))"), 5000);
  // The sidebar calls preventDefault on every dragover, so the result is read
  // after Svelte has applied the update, not from dispatchEvent's return value.
  await tab.evaluate(`(() => {
    const transfer = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    fire(${rowSelector("Quarto subsection")}, "dragover");
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await tab.evaluate(`document.querySelector('.outline .outline-drop-before') === null`), true, "a section's own subsection is not offered as a drop target");
  await tab.evaluate(`(() => {
    const transfer = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const end = document.querySelector('.outline .outline-drop-end');
    fire(end, "dragover");
    fire(end, "drop");
    fire(${rowSelector("Quarto heading")}, "dragend");
  })()`);
  await until("a drop at the end moves the section", async () => (await tab.evaluate("window.editorState().text")) === movedDown, 5000);
  assert.equal(await tab.evaluate("Boolean(document.querySelector('.outline .outline-drop-end'))"), false, "the end zone goes away after the drop");
  assert.match(await tab.evaluate("window.roomControl.snapshot('chapter.qmd')"), /Quarto source\.\n\n# Quarto heading/, "the move reaches the shared document");

  // A document-only desktop layout still exposes the outline and a heading
  // jump brings the source back when a person asks to inspect it.
  await openFile("a-main.html");
  await tab.evaluate(`(() => {
    const button = document.querySelector('button[aria-label^="Layout"]');
    if (!button) throw new Error("no Layout control");
    button.click();
    return true;
  })()`);
  await until("document-only layout", () => tab.evaluate("document.querySelector('main.reader')?.classList.contains('no-preview') === false"), 10000);
  await until("hidden source", () => tab.evaluate("getComputedStyle(document.querySelector('.editorpane')).display === 'none'"), 5000);
  await openOutline();
  await clickHeading("HTML heading");
  assert.equal(await visible('.editorpane'), true, "outline jump reveals source from document-only layout");

  // The eye in the file list locks the preview on a file and leaves the
  // source where it is.
  await openFile("notes.md");
  await openFiles();
  await until("paper.typ lock eye", () => tab.evaluate(`Boolean(document.querySelector('.explorer-row[data-tip="paper.typ"] button[aria-label="Lock preview on paper.typ"]'))`), 5000);
  await click('.explorer-row[data-tip="paper.typ"] button.explorer-preview');
  await until("the eye is solid on paper.typ", () => tab.evaluate(`Boolean(document.querySelector('.explorer-row[data-tip="paper.typ"] button[aria-label="Unlock the preview"]'))`), 5000);
  assert.equal(await tab.evaluate(`window.editorState().text.includes("Typst")`), false, "the eye does not open paper.typ in the source");
  // The source moves and the lock stays.
  await openFile("a-main.html");
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('.explorer-row[data-tip="paper.typ"] button[aria-label="Unlock the preview"]')) === true`), true, "opening another file leaves the lock where it is");
  await click('.explorer-row[data-tip="paper.typ"] button[aria-label="Unlock the preview"]');
  await until("the lock is released", () => tab.evaluate(`!document.querySelector('button[aria-label="Unlock the preview"]')`), 5000);
  await openFile("notes.md");

  // On a phone the outline is a workspace tab, and choosing a heading reveals
  // the source tab instead of leaving the user in the sidebar.
  await tab.resize(390, 844);
  await flush();
  await openFile("notes.md");
  // On a phone the eye locks the preview and shows it, and leaves the source alone.
  await mobileNav("Files");
  await until("chapter.qmd preview eye", () => visible('.explorer-row[data-tip="chapter.qmd"] button.explorer-preview'), 5000);
  await click('.explorer-row[data-tip="chapter.qmd"] button.explorer-preview');
  await until("the eye locks chapter.qmd on a phone", () => tab.evaluate("document.querySelector('main.reader')?.classList.contains('mobile-document')"), 5000);
  await flush();
  assert.equal(await tab.evaluate("document.querySelector('main.reader')?.classList.contains('mobile-document')"), true, "the eye on a phone shows the preview");
  await openFile("notes.md");
  await mobileNav("Outline");
  await waitOutline();
  await clickHeading("Markdown heading");
  assert.equal(await tab.evaluate("document.querySelector('main.reader')?.classList.contains('mobile-source')"), true, "mobile outline jump reveals source");
  assert.equal(await visible('.viewport'), false, "mobile source view hides the document");
  assert.equal(await visible('.editorpane'), true, "mobile source view shows the editor");

  await flush();
  const resizeNotifications = await tab.evaluate("window.resizeNotifications");
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(await tab.evaluate("window.resizeNotifications"), resizeNotifications, "pane layout settles without a continuing resize loop");
  const pageBounds = await tab.evaluate(`(() => {
    const outside = [...document.querySelectorAll('body *')].flatMap((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (!node.getClientRects().length || style.display === 'none' || style.visibility === 'hidden'
          || (rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1)) return [];
      return [{tag:node.tagName.toLowerCase(),className:typeof node.className === 'string' ? node.className : '',
        top:rect.top,left:rect.left,right:rect.right,bottom:rect.bottom}];
    });
    return {innerWidth,innerHeight,scrollWidth:document.documentElement.scrollWidth,
      scrollHeight:document.documentElement.scrollHeight,outside:outside.slice(0,15)};
  })()`);
  assert.ok(pageBounds.scrollWidth <= pageBounds.innerWidth && pageBounds.scrollHeight <= pageBounds.innerHeight,
    `mobile outline navigation keeps the page inside the viewport: ${JSON.stringify(pageBounds)}`);
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);
  console.log("outline-browser: five source formats, caret jumps, file switching, live remote updates, empty files, responsive reveal and accessibility passed");
} finally {
  await tab?.close();
  httpServer?.close();
  removeTemporary(temp);
}
