// Mount the real Reader and its styles with a mocked room.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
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
const temp = mkdtempSync(join(tmpdir(), "librepaper-reader-controls-"));
const entry = join(temp, "entry.js");
const room = join(temp, "room.js");
const out = join(temp, "build");
const compilerRoot = process.env.LP_COMPILER_VISUAL || join(root, "web/wasm/compiler-visual");
const markdownProbe = join(compilerRoot, "markdown-probe.wasm");
const markdownProbeBytes = readFileSync(markdownProbe);
writeFileSync(room, `
import { LoroDoc, LoroText } from "loro-crdt";
const encode = b => btoa(String.fromCharCode(...b));
const server = new LoroDoc();
const files = server.getMap("files"), paths = server.getMap("paths");
const text = new LoroText(); text.insert(0, "a line of source");
files.setContainer("main", text); paths.set("main", "main.md");
server.commit();
const update = encode(server.export({ mode: "update" }));
const vector = encode(server.oplogVersion().encode());
export function openRoom(slug, {onMessage, onConnected}) {
  queueMicrotask(() => onConnected(true));
  return {
    send(message) { if (message.type === "doc-open") queueMicrotask(() => onMessage({type:"doc-state", protocol:"librepaper.room.v3", vector, durableVector: vector, updates:[update]})); return {ok:true}; },
    sendLive() { return {ok:true}; },
    close() {}
  };
}
`);
writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
window.testErrors = [];
window.addEventListener('error', event => window.testErrors.push(event.message));
globalThis.WebSocket = class { constructor(){ queueMicrotask(() => this.onopen?.()); } send(){} close(){} };
globalThis.fetch = async (url) => {
  const path = String(url);
  if (path.endsWith('/me')) return Response.json({name:'Tester',providers:[]});
  if (path.endsWith('/config')) return Response.json({ extensions: ['.html', '.md'], text_extensions: ['.html', '.md'], asset_extensions: ['.png'], derived_extensions: [] });
  if (path === '/api/documents/paper') return Response.json({title:'Browser fixture',created_at:'test',role:'editor',source_format:'markdown',docs_origin:location.origin});
  if (path.endsWith('/frame')) return Response.json({token:'frame-token',until:9999999999});
  if (path.includes('/comments')) return { ok:true, json:async()=>({comments:[]}) };
  return { ok:false, json:async()=>({}) };
};
const { default: Reader } = await import(${JSON.stringify(join(root, "web/src/components/Reader.svelte"))});
const { mount } = await import(${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))});
mount(Reader, {target:document.body});
`);

let serverHttp;
before(async () => {
  await build({
    configFile: false, define: { ...KATEX_DEFINE, "import.meta.env.LP_COMPILER_VISUAL": JSON.stringify("/compiler-visual") }, root: join(root, "web"), resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte(), { name: "mock-room", enforce: "pre", resolveId(id) { if (id === "../lib/room.js" || id === "../room.js" || id.endsWith("/src/lib/room.js")) return room; } }],
    build: { outDir: out, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "check.js" } }, logLevel: "error",
  });
  serverHttp = createServer((req, res) => {
    if (serveKatex(req, res)) return;
    if (req.url === "/compiler-visual/markdown-probe.wasm") {
      res.setHeader("content-type", "application/wasm");
      res.end(markdownProbeBytes);
      return;
    }
    if (req.url === "/docs/paper") {
      res.setHeader("content-type", "text/html");
      res.end('<!doctype html><html data-theme="librepaper"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/librepaper-web.css"></head><body><script type="module" src="/check.js"></script></body></html>');
      return;
    }
    const file = join(out, req.url.split("?")[0].slice(1));
    try { res.setHeader("content-type", contentType(file)); res.end(readFileSync(file)); }
    catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve, reject) => { serverHttp.once("error", reject); serverHttp.listen(0, "127.0.0.1", resolve); });

});
after(() => {
  serverHttp?.close();
  removeTemporary(temp);
});

function readerScenario(name, portBase, run) {
  test(name, async (t) => {
    const b = await browser("chromium", join(temp, name), portBase + Math.floor(Math.random() * 1000));
    t.after(() => b.close());
    await b.resize(1400, 900);
    await b.navigate(`http://127.0.0.1:${serverHttp.address().port}/docs/paper`);
    const flush = () => b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await run(b, flush);
  });
}

const selectReaderControl = async (b, selector, label) => {
  await b.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await until(label, () => b.evaluate(`document.querySelector(${JSON.stringify(selector)})?.getAttribute("aria-pressed") === "true"`), 5000);
};

const clickAtSelector = async (b, selector, flush, text = "") => {
  const point = await until(`position ${selector}`, () => b.evaluate(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getBoundingClientRect().width > 0 && el.textContent.includes(${JSON.stringify(text)}));
    const r = node?.getBoundingClientRect();
    return r?.width && r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight ? {x:r.left+r.width/2,y:r.top+r.height/2} : null;
  })()`), 5000);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await b.command("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
  }
  await flush();
};

readerScenario("visual-toolbar-overflow", 23000, async (b, flush) => {
  await until("the source editor", () => b.evaluate('Boolean(document.querySelector(".cm-content"))'), 15000);
  const pickerOnRight = () => b.evaluate(`(() => {
    const pane = document.querySelector(".editorpane")?.getBoundingClientRect();
    const picker = document.querySelector(".editorpane .editor-mode-picker")?.getBoundingClientRect();
    return Boolean(pane && picker?.width && Math.abs(pane.right - picker.right) < 24);
  })()`);
  await until("source picker at the right edge", pickerOnRight, 5000);
  assert.equal(await b.evaluate('Boolean(document.querySelector(".editorpane .pm-heading-control, .editorpane button[aria-label=Bold]"))'), false, "source mode omits formatting commands");
  await selectReaderControl(b, '.editor-mode-picker [data-mode="visual"]', "Visual editor mode");
  await selectReaderControl(b, '.layout-picker [data-layout="source"]', "Editor layout");
  await until("the visual editor", () => b.evaluate('Boolean(document.querySelector(".pm-paper .ProseMirror"))'), 5000);

  await until("visual picker at the right edge", pickerOnRight, 5000);
  const state = () => b.evaluate(`(() => {
    const band = [...document.querySelectorAll(".pm-app-toolbar .tool-band")].find(node => !node.closest("[inert]") && node.getClientRects().length);
    const more = band?.querySelector(".band-more-slot button[aria-label=More]");
    const controls = [...(band?.querySelectorAll("button, select") || [])].filter(node => !node.closest("[inert]") && node.getClientRects().length);
    const ys = controls.map(node => Math.round(node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2));
    return { more: Boolean(more), rows: new Set(ys).size, heading: controls.some(node => node.matches('button.pm-heading-control[aria-label="Block style"]')) };
  })()`);
  await until("wide desktop shows every command", async () => !(await state()).more, 5000);

  await selectReaderControl(b, '.layout-picker [data-layout="split"]', "Split layout");
  await b.resize(1100, 900);
  await flush();
  await until("the overflow control", async () => (await state()).more, 5000);
  const narrow = await state();
  assert.equal(narrow.rows, 1, "the visible toolbar controls stay on one row");
  assert.equal(narrow.heading, true, "the heading control remains pinned in the toolbar");

  await clickAtSelector(b, ".pm-paper .ProseMirror p", flush);
  await clickAtSelector(b, ".pm-app-toolbar .band-more-slot button[aria-label=More]", flush);
  await clickAtSelector(b, '.explorer-menu [role="menuitem"]', flush, "Bulleted list");
  assert.equal(await b.evaluate('document.querySelector(".pm-paper").visualEditor.getSource()'), "- a line of source", "the overflow command formats the paragraph as a list");
  assert.equal(await b.evaluate('document.activeElement?.closest(".pm-paper .ProseMirror") !== null'), true, "the list command returns focus to the editor");

  await clickAtSelector(b, ".pm-app-toolbar .band-more-slot button[aria-label=More]", flush);
  await clickAtSelector(b, '.explorer-menu [role="menuitem"]', flush, "Insert citation");
  await until("the citation picker", () => b.evaluate('Boolean(document.querySelector(".pm-citation-picker[open]"))'), 5000);
  assert.equal(await b.evaluate('document.activeElement?.closest(".pm-citation-picker") !== null'), true, "the citation command focuses its picker");
  for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until("the citation picker to close", () => b.evaluate('!document.querySelector(".pm-citation-picker[open]")'), 5000);

  await selectReaderControl(b, '.layout-picker [data-layout="source"]', "Editor layout restored");
  await b.resize(1400, 900);
  await flush();
  await until("the overflow control to disappear", async () => !(await state()).more, 5000);
  assert.deepEqual(await b.evaluate("window.testErrors"), []);
});

readerScenario("menubar", 19000, async (b, flush) => {
  // Edit and Insert appear disabled while the source editor starts.
  await until("the bar to be enabled", () => b.evaluate(`
    ["file", "edit", "insert", "view"].every(id => {
      const item = document.querySelector('[data-menubar="' + id + '"]');
      return item && !item.disabled && item.dataset.disabled !== "true";
    })
  `), 30000);

  const centre = (name) => b.evaluate(`(() => { const r = document.querySelector('[data-menubar=${JSON.stringify(name)}]').getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2}; })()`);
  // Zag reads real pointer events; a synthetic `click()` does not open a menu.
  const press = async (name) => {
    const { x, y } = await centre(name);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await b.command("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
    }
    await flush();
  };
  const point = async (name) => {
    const { x, y } = await centre(name);
    await b.command("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await flush();
  };
  const key = async (value, code, windowsVirtualKeyCode) => {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: value, code, windowsVirtualKeyCode });
    await flush();
  };
  const opened = () => b.evaluate('[...document.querySelectorAll("[data-menubar]")].filter(node => node.dataset.state === "open").map(node => node.dataset.menubar)');
  const waitForOpen = (name) => until(`${name} menu opens`, async () => {
    const menus = await opened();
    return menus.length === 1 && menus[0] === name;
  }, 5000);

  assert.deepEqual(await opened(), [], "the bar is closed until something asks for it");

  // Pointing at a word while the bar is at rest must not open anything: a
  // menu bar is not a hover menu.
  await point("edit");
  assert.deepEqual(await opened(), [], "hover alone opens nothing");

  await press("file");
  assert.deepEqual(await opened(), ["file"], "pressing File opens File");

  // The whole point of a bar: with one menu open, the next one is a slide
  // away, and only one is ever open.
  await point("edit");
  await waitForOpen("edit");
  assert.deepEqual(await opened(), ["edit"], "sliding onto Edit moves the menu there");

  await key("ArrowRight", "ArrowRight", 39);
  await waitForOpen("insert");
  assert.deepEqual(await opened(), ["insert"], "the right arrow walks the row");
  await key("ArrowLeft", "ArrowLeft", 37);
  await waitForOpen("edit");
  assert.deepEqual(await opened(), ["edit"], "and the left arrow walks back");

  await key("Escape", "Escape", 27);
  assert.deepEqual(await opened(), [], "Escape closes the bar");

  // Pressing the open word again closes it rather than reopening it.
  await press("view");
  assert.deepEqual(await opened(), ["view"]);
  await press("view");
  assert.deepEqual(await opened(), [], "pressing the open word closes it");

  // What the keyboard already does, said in the menu. Not in Vim or Emacs
  // mode, where the keys belong to the mode -- that is Reader's own test.
  await press("edit");
  const shortcuts = await b.evaluate('[...document.querySelectorAll(".menuitem-keys")].map(node => node.textContent)');
  assert.ok(shortcuts.some((keys) => /Z$/.test(keys)), "Undo names its shortcut: " + JSON.stringify(shortcuts));

  // Every name in a menu starts at the same place, whether or not its line
  // carries a tick.
  await press("view");
  const starts = await b.evaluate(`(() => {
    const trigger = document.querySelector("[data-menubar=view]");
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    return [...panel.querySelectorAll(".menuitem")].map(item => Math.round(item.getBoundingClientRect().left + parseFloat(getComputedStyle(item).paddingLeft)));
  })()`);
  assert.ok(starts.length > 3, "the View menu has lines to compare");
  assert.equal(new Set(starts).size, 1, "every name starts at one place: " + JSON.stringify(starts));
  await key("Escape", "Escape", 27);

  // Edit > Word count opens a dialog that counts the source: "a line of
  // source" is four words.
  await press("edit");
  const item = await b.evaluate(`(() => {
    const trigger = document.querySelector("[data-menubar=edit]");
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    const node = [...panel.querySelectorAll(".menuitem")].find(node => node.textContent.includes("Word count"));
    const r = node?.getBoundingClientRect();
    return r ? {x: r.left + r.width/2, y: r.top + r.height/2} : null;
  })()`);
  assert.ok(item, "the Edit menu offers Word count");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await b.command("Input.dispatchMouseEvent", { type, x: item.x, y: item.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
  }
  await until("the word count dialog", () => b.evaluate(`document.querySelector(".word-total")?.textContent.trim() === "4 words"`), 5000);
  assert.equal(await b.evaluate(`document.querySelector(".word-scope")?.textContent.trim()`), "in main.md");
  await key("Escape", "Escape", 27);
  await until("the word count dialog to close", () => b.evaluate(`!document.querySelector(".word-total")`), 5000);

  // Help > Report a problem opens Settings with the diagnostics in view: the
  // desktop app's macOS menu no longer carries them. A short window puts them
  // below the fold, so only the scroll brings them into view.
  await b.resize(1400, 420);
  await flush();
  await press("help");
  const report = await b.evaluate(`(() => {
    const trigger = document.querySelector("[data-menubar=help]");
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    const node = [...panel.querySelectorAll(".menuitem")].find(node => node.textContent.includes("Report a problem"));
    const r = node?.getBoundingClientRect();
    return r ? {x: r.left + r.width/2, y: r.top + r.height/2} : null;
  })()`);
  assert.ok(report, "the Help menu offers Report a problem");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await b.command("Input.dispatchMouseEvent", { type, x: report.x, y: report.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
  }
  await until("the diagnostics in view", () => b.evaluate(`(() => {
    const node = document.getElementById("diagnostics-report");
    if (!node) return false;
    const r = node.getBoundingClientRect();
    return node.closest(".settings-body").scrollTop > 0 && r.top >= 0 && r.top < innerHeight;
  })()`), 5000);

  assert.deepEqual(await b.evaluate("window.testErrors"), []);
});

readerScenario("shortcuts", 21000, async (b, flush) => {
  await until("the source", () => b.evaluate('Boolean(document.querySelector(".cm-content"))'), 15000);

  const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
  // A chord, sent the way the browser sends one. `text` is what makes a key
  // insert a character: without it CodeMirror hears the keydown and types
  // nothing, which is exactly the difference this test is about.
  const key = async (value, { code = "", modifiers = 0, text = undefined, virtual = 0 } = {}) => {
    const held = Array.isArray(modifiers) ? modifiers.reduce((all, name) => all | MODIFIER[name], 0) : modifiers;
    await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: value, code, modifiers: held, text, windowsVirtualKeyCode: virtual });
    await b.command("Input.dispatchKeyEvent", { type: "keyUp", key: value, code, modifiers: held, windowsVirtualKeyCode: virtual });
    await flush();
  };
  const dialog = () => b.evaluate(`(() => {
    const open = document.querySelector('[role="dialog"][data-state="open"]');
    return open ? (open.querySelector("[data-part=title], .modal-page-title")?.textContent || "").trim() : "";
  })()`);
  const focusIn = () => b.evaluate('document.activeElement?.closest("[id^=sidebar-panel-]")?.id || document.activeElement?.tagName || ""');
  const focusBody = () => b.evaluate('document.getElementById("main").focus()');
  const focusSource = () => b.evaluate('document.querySelector(".cm-content").focus()');
  const source = () => b.evaluate('document.querySelector(".cm-content").textContent');

  /* ------------------------------------------------- ? is the settings, and a letter */

  await focusBody();
  await key("?", { code: "Slash", modifiers: ["shift"], virtual: 191 });
  await until("? on the page opens the settings", async () => (await dialog()) === "Settings", 4000);

  // The table is the registry drawn: keycaps, grouped, with the commands the
  // workspace is currently offering named. It lives on the Editor page of the
  // settings, under #editor-shortcuts.
  const table = await b.evaluate(`(() => {
    const open = document.querySelector('[role="dialog"][data-state="open"]');
    const row = open.querySelector("#editor-shortcuts");
    if (!row) return null;
    return {
      caps: [...row.querySelectorAll("kbd")].map(node => node.textContent),
      names: [...row.querySelectorAll("th[scope=row]")].map(node => node.textContent.trim()),
      groups: [...row.querySelectorAll("h3")].map(node => node.textContent.trim()),
    };
  })()`);
  assert.ok(table, "? opens the settings with the shortcut table on the Editor page");
  assert.ok(table.groups.includes("Navigation"), "the table is grouped: " + JSON.stringify(table.groups));
  assert.ok(table.names.includes("Command palette"), "and names the commands: " + JSON.stringify(table.names));
  assert.ok(table.caps.includes("Ctrl") && table.caps.includes("Alt"), "with this platform's modifier labels: " + JSON.stringify(table.caps));
  assert.ok(!table.caps.includes("⌘"), "and not the other platform's");

  await key("Escape", { code: "Escape", virtual: 27 });
  assert.equal(await dialog(), "", "Escape closes the settings");

  // The same key, in the source, is a question mark. This is the whole reason
  // the dispatcher asks whether a chord could have been typed.
  const before = await source();
  await focusSource();
  await key("?", { code: "Slash", modifiers: ["shift"], text: "?", virtual: 191 });
  assert.equal(await dialog(), "", "? in the source opens nothing");
  assert.equal(await source(), `?${before}`, "it types a question mark");

  /* ------------------------------------------- a chord nobody can type as text */

  const layout = () => b.evaluate('[...document.getElementById("main").classList].filter(name => name.startsWith("no-") || name === "editing").sort().join(" ")');
  await focusSource();
  const first = await layout();
  await key("\\", { code: "Backslash", modifiers: ["ctrl"], virtual: 220 });
  const second = await layout();
  assert.notEqual(second, first, "Ctrl+\\ cycles the layout from inside the editor");
  assert.equal(await source(), `?${before}`, "and types nothing");
  await key("\\", { code: "Backslash", modifiers: ["ctrl"], virtual: 220 });
  await key("\\", { code: "Backslash", modifiers: ["ctrl"], virtual: 220 });
  assert.equal(await layout(), first, "three presses walk the three arrangements and come home");

  // Editor mode is separate from the desktop pane arrangement. Preview hides
  // the source pane, and returning to Editor keeps Visual selected.
  const select = (selector, label) => selectReaderControl(b, selector, label);
  await select('.editor-mode-picker [data-mode="visual"]', "Visual editor mode");
  await select('.layout-picker [data-layout="document"]', "Preview layout");
  assert.equal(await b.evaluate('Boolean(document.querySelector(".editor-mode-picker")?.getClientRects().length)'), false, "Preview hides the editor mode picker");
  await select('.layout-picker [data-layout="source"]', "Editor layout returns");
  assert.equal(await b.evaluate('document.querySelector(".editor-mode-picker [data-mode=visual]")?.getAttribute("aria-pressed")'), "true", "Preview keeps the Visual editor mode selected");
  await until("Visual editor is visible again", () => b.evaluate('Boolean(document.querySelector(".pm-paper .ProseMirror")?.getClientRects().length)'), 5000);
  await select('.layout-picker [data-layout="split"]', "split layout restored");
  await select('.editor-mode-picker [data-mode="source"]', "Source editor mode restored");
  assert.equal(await b.evaluate('Boolean(document.querySelector(".cm-editor")?.getClientRects().length)'), true, "Source editor is visible after restoring Source mode");

  /* ------------------------------------------------------- bold and italic */

  // The editor answers these itself, in the markup of the file's format.
  await focusSource();
  await key("a", { code: "KeyA", modifiers: ["ctrl"], virtual: 65 });
  await key("b", { code: "KeyB", modifiers: ["ctrl"], virtual: 66 });
  assert.equal(await source(), `**?${before}**`, "Ctrl+B wraps the selection in Markdown bold");
  await key("b", { code: "KeyB", modifiers: ["ctrl"], virtual: 66 });
  assert.equal(await source(), `?${before}`, "and a second press takes it off again");
  await key("i", { code: "KeyI", modifiers: ["ctrl"], virtual: 73 });
  assert.equal(await source(), `*?${before}*`, "Ctrl+I wraps it in italic");
  await key("i", { code: "KeyI", modifiers: ["ctrl"], virtual: 73 });
  assert.equal(await source(), `?${before}`, "and a second press takes it off again");

  /* --------------------------------------------------------- focusing a panel */

  await focusSource();
  await key("e", { code: "KeyE", modifiers: ["ctrl", "alt"], virtual: 69 });
  assert.equal(await focusIn(), "sidebar-panel-files", "Ctrl+Alt+E puts the keyboard in the Files panel");

  /* -------------------------------------------------------------- the palette */

  await focusSource();
  await key("p", { code: "KeyP", modifiers: ["ctrl", "alt"], virtual: 80 });
  assert.equal(await dialog(), "Run a command", "Ctrl+Alt+P opens the palette");

  for (const letter of ["o", "u", "t"]) await key(letter, { code: `Key${letter.toUpperCase()}`, text: letter, virtual: letter.toUpperCase().charCodeAt(0) });
  const offered = await b.evaluate('[...document.querySelectorAll(\'[role="option"]\')].map(node => node.querySelector(".result-name").textContent.trim())');
  assert.ok(offered.includes("Focus Outline"), "typing filters to what was asked for: " + JSON.stringify(offered));
  assert.ok(!offered.includes("Compile now"), "and leaves out what was not");

  // What the palette runs is what the shortcut runs, which is why this ends
  // with the focus in the panel rather than with a panel merely open.
  await key("Enter", { code: "Enter", virtual: 13 });
  await flush();
  await until("the outline", () => b.evaluate('document.activeElement?.closest("#sidebar-panel-outline") !== null'), 4000);
  assert.equal(await dialog(), "", "and the palette closes behind it");

  /* ----------------------------------------------------- the insert palettes */

  // Each opens over the editor with the keyboard where the palette starts, and
  // hands the keyboard back to the editor however it closes.
  const active = () => b.evaluate('document.activeElement?.matches("input[type=search]") ? "search" : document.activeElement?.closest(".cm-editor") ? "editor" : document.activeElement?.matches("[data-template]") ? "tile" : document.activeElement?.tagName || ""');
  await focusSource();
  await key("s", { code: "KeyS", modifiers: ["ctrl", "alt"], virtual: 83 });
  await until("the Symbols overlay", async () => (await dialog()) === "Insert symbol" && (await active()) === "search", 4000);
  const typed = await source();
  await b.evaluate('document.querySelector(".symbol-palette [data-symbol]").click()');
  await until("the symbol inserted", async () => (await source()) !== typed, 4000);
  // The picker stays open for the next symbol, and the focus stays out of the editor.
  assert.equal(await dialog(), "Insert symbol", "a picked symbol keeps the picker open");
  assert.notEqual(await active(), "editor", "and the focus is not handed to the editor");
  await key("Escape", { code: "Escape", virtual: 27 });
  await until("the Symbols overlay closed", async () => (await dialog()) === "" && (await active()) === "editor", 4000);

  await key("t", { code: "KeyT", modifiers: ["ctrl", "alt"], virtual: 84 });
  await until("the Math overlay", async () => (await dialog()) === "Math" && (await active()) === "tile", 4000);
  await b.evaluate('document.querySelector("[data-template]").click()');
  await until("a template form", () => b.evaluate('Boolean(document.querySelector(".math-form"))'), 4000);
  // The dialog hears Escape first. In a form, the press is the form's.
  await key("Escape", { code: "Escape", virtual: 27 });
  await until("back at the tiles", () => b.evaluate('!document.querySelector(".math-form")'), 4000);
  assert.equal(await dialog(), "Math", "Escape in a template form goes back to the tiles");
  await key("Escape", { code: "Escape", virtual: 27 });
  await until("the editor again", async () => (await dialog()) === "" && (await active()) === "editor", 4000);

  /* ------------------------------------------------------------ the settings */

  // The same table, in the other place it is offered: beside the choice of
  // editor keys, which is the setting that decides who owns half of it. The
  // same table, literally, and this is what says so.
  await focusBody();
  await key(",", { code: "Comma", modifiers: ["ctrl"], virtual: 188 });
  await until("Ctrl+, opens the settings", async () => (await dialog()) === "Settings", 4000);
  // Settings opens on General. The table is on the Editor page.
  await b.evaluate(`[...document.querySelectorAll(".settings-nav-item")].find((node) => node.textContent.trim() === "Editor").click()`);
  await until("the editor page", () => b.evaluate(`Boolean(document.getElementById("editor-shortcuts"))`), 4000);
  const listed = await b.evaluate(`(() => {
    const row = document.getElementById("editor-shortcuts");
    if (!row) return null;
    return {
      names: [...row.querySelectorAll("th[scope=row]")].map(node => node.textContent.trim()),
      caps: [...row.querySelectorAll("kbd")].map(node => node.textContent),
    };
  })()`);
  assert.ok(listed, "the editor settings carry a shortcuts row");
  // The same commands in the same order with the same keys. Not the same
  // availability: a question mark was typed into the source since ? opened the
  // settings, so there is something to undo now and the table says so. That it
  // moved is the point -- this is the workspace as it stands, not a picture of
  // it taken when the page loaded.
  const plain = (names) => names.map((name) => name.replace(/\(not available here\)$/, ""));
  assert.deepEqual(plain(listed.names), plain(table.names), "it is the table ? opened, not a second copy of it");
  assert.deepEqual(listed.caps, table.caps);
  assert.ok(table.names.includes("Undo(not available here)"), "nothing had been typed when ? opened the settings");
  assert.ok(listed.names.includes("Undo"), "and something had by the time Ctrl+, opened them");
  await key("Escape", { code: "Escape", virtual: 27 });
  assert.equal(await dialog(), "");

  /* ------------------------------------------------- what the browser keeps */

  // Ctrl+T is the browser's. Nothing in the page may answer it, and nothing
  // may cancel it either.
  await focusBody();
  // Registered without capture and after the reader's own handler, so it reads
  // `defaultPrevented` as the browser will: whatever the page did, it did
  // before this runs.
  await b.evaluate(`(() => {
    let prevented = null;
    const listen = event => { prevented = event.defaultPrevented; };
    window.addEventListener("keydown", listen);
    window.__claimed = () => prevented;
  })()`);
  await key("t", { code: "KeyT", modifiers: ["ctrl"], virtual: 84 });
  assert.equal(await dialog(), "", "Ctrl+T opens nothing of ours");
  assert.equal(await b.evaluate("window.__claimed()"), false, "and nothing cancels it");

  // While a chord we do claim is cancelled, so the browser does not also act
  // on it. The two assertions are one rule read from both sides.
  await key("\\", { code: "Backslash", modifiers: ["ctrl"], virtual: 220 });
  assert.equal(await b.evaluate("window.__claimed()"), true, "a chord we answer is cancelled");

  assert.deepEqual(await b.evaluate("window.testErrors"), []);
});
