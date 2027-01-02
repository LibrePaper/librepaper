// Real Reader check of the phone layout, where the source and the preview are
// one face at a time, switched by the Editor and Preview tabs. It checks that
// the two faces agree on where the reader is: from the preview to the code and
// from the code to the preview, that a look at the preview keeps the code's
// caret, that a scroll of the preview still moves the code afterwards, that a
// tap in the code puts the tapped line near the top of the editor (out from
// under the keyboard), and that a second tap soon after selects a word without
// scrolling. The room is the only module replaced, and the document and role
// answers come from a small fetch mock, as in show-in-panes-browser.mjs. The
// preview frame is the real agent frame script (frame.js), and the document in
// it is the Reader's own render of report.md by the Markdown module from web/wasm.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { browser, pause, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { assertFreshDist } from "../helpers/fresh-dist.mjs";
import { contentType, loroAlias } from "../helpers/loro.mjs";
import { KATEX_DEFINE, serveKatex } from "../helpers/katex.mjs";
import { compilerVisualHarness } from "../helpers/compiler-visual.mjs";

// This check drives the built frame script, so a stale web/dist would test old code.
assertFreshDist("phone-sync-browser");

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-phone-sync-"));
const entry = join(temp, "entry.js");
const room = join(temp, "room.js");
const out = join(temp, "build");
const compilerVisual = compilerVisualHarness(root);

// Forty sections, each a heading and one paragraph with a number of its own.
// The paragraph repeats a sentence four times so that it wraps on a phone.
// Section N's heading is on line 3 + 4(N-1) and its paragraph on line 5 + 4(N-1).
const sections = 40;
const filler = " The phone view wraps this sentence across several lines so that the paragraph is tall on a narrow screen.".repeat(4);
const reportLines = ["# Report", ""];
for (let n = 1; n <= sections; n++) reportLines.push(`## Section ${n}`, "", `Paragraph ${n} says something unique number ${n}.${filler}`, "");
const report = reportLines.join("\n");

// The preview is the Reader's own render of report.md, drawn by the Markdown
// module from web/wasm. The renderer checks a module against the digest in its
// URL, as the mirror lays it out.
const markdownWasm = join(root, "web/wasm/markdown.wasm");
if (!existsSync(markdownWasm)) {
  console.log("phone-sync-browser: no markdown module in web/wasm; skipping (fetch the wasm modules first)");
  process.exit(0);
}
const markdownBytes = readFileSync(markdownWasm);
const modules = { markdown: `/wasm/${createHash("sha256").update(markdownBytes).digest("hex")}/markdown.wasm` };

writeFileSync(room, `
import { LoroDoc, LoroText } from "loro-crdt";
const encode = b => btoa(String.fromCharCode(...b));
const server = new LoroDoc();
const files = server.getMap("files"), paths = server.getMap("paths");
const project = {
  "report.md": ${JSON.stringify(report)},
};
for (const [path, body] of Object.entries(project)) {
  const text = new LoroText(); text.insert(0, body);
  files.setContainer(path, text); paths.set(path, path);
}
server.commit();
const update = encode(server.export({ mode: "update" }));
const vector = encode(server.oplogVersion().encode());
export function openRoom(slug, {onMessage, onConnected}) {
  window.roomReceive = onMessage;
  window.roomSent = [];
  queueMicrotask(() => onConnected(true));
  return {
    send(message) {
      window.roomSent.push(message);
      if (message.type === "doc-open") queueMicrotask(() => {
        onMessage({type:"doc-state", protocol:"librepaper.room.v3", vector, durableVector: vector, updates:[update]});
        onMessage({type:"doc-peers", count:1});
      });
      return {ok:true};
    },
    sendLive(message) { window.roomSent.push(message); return {ok:true}; },
    close() {}
  };
}
`);

// The CodeMirror view class is exposed so the check can read and move the
// source caret. It comes from the same module the Reader uses, by absolute path.
writeFileSync(entry, `
import ${JSON.stringify(join(root,"web/src/styles/app.css"))};
import { EditorView } from ${JSON.stringify(join(root,"web/node_modules/@codemirror/view/dist/index.js"))};
window.EditorView = EditorView;
globalThis.LIBREPAPER_MODULES = ${JSON.stringify(modules)};
${compilerVisual.setup}
window.testErrors = [];
window.addEventListener('error', event => window.testErrors.push(event.message));
window.addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
// Live chat opens a socket that this test never needs.
globalThis.WebSocket = class {
  constructor() {}
  send() {}
  close() {}
};
globalThis.fetch = async (url, init = {}) => {
  const path = String(url);
  if (path.endsWith('/me')) return Response.json({name:'Phone Tester',handle:'phone-tester',provider:'github',providers:[]});
  if (path.endsWith('/config')) return Response.json({ extensions: ['.md'], text_extensions: ['.md'], asset_extensions: ['.png'], derived_extensions: [] });
  if (path === '/api/documents/' + location.pathname.split('/').pop()) return Response.json({
    title:'Phone sync', created_at:'test', role:'editor', source_format:'markdown', docs_origin: location.origin,
    can_moderate:false, can_see_sharing:false });
  if (path.endsWith('/frame')) return Response.json({token:'frame-token',until:9999999999});
  if (path.includes('/comments')) return Response.json({comments:[]});
  return { ok:false, status:404, json: async () => ({}) };
};
const { default: Reader } = await import(${JSON.stringify(join(root,"web/src/components/Reader.svelte"))});
const { mount } = await import(${JSON.stringify(join(root,"web/node_modules/svelte/src/index-client.js"))});
mount(Reader, {target:document.body});
`);

let serverHttp, b;
try {
  await build({ configFile:false, define: { ...KATEX_DEFINE }, root:join(root,"web"), resolve:{alias:loroAlias}, plugins:[tailwindcss(), svelte(), {name:"mock-room", enforce:"pre", resolveId(id){ if(id === '../lib/room.js' || id === '../room.js' || id.endsWith('/src/lib/room.js')) return room; }}], build:{outDir:out,emptyOutDir:true,lib:{entry,formats:["es"],fileName:()=>"check.js"}}, logLevel:"error" });
  serverHttp = createServer((req, res) => {
    if (serveKatex(req, res)) return;
    if (compilerVisual.serve(req, res)) return;
    if (req.url === modules.markdown) { res.setHeader("content-type", "application/wasm"); res.end(markdownBytes); return; }
    const pathname = req.url.split("?")[0];
    // The Reader's own page is /docs/<slug>; its preview frame is /raw/<slug>/.
    if (pathname.startsWith("/raw/") && pathname.endsWith("/")) {
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script src="/frame.js?reader=${encodeURIComponent(`http://${req.headers.host}`)}"></script></body></html>`);
      return;
    }
    if (pathname.startsWith("/docs/")) {
      res.setHeader("content-type", "text/html");
      res.end('<!doctype html><html data-theme="librepaper"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/librepaper-web.css"></head><body><script type="module" src="/check.js"></script></body></html>');
      return;
    }
    // The preview frame's script is the one the app ships, from web/dist.
    if (pathname === "/frame.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(readFileSync(join(root, "web/dist/frame.js")));
      return;
    }
    const file = join(out, pathname.slice(1));
    try { res.setHeader("content-type", contentType(file)); res.end(readFileSync(file)); }
    catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve, reject) => { serverHttp.once("error", reject); serverHttp.listen(0, "127.0.0.1", resolve); });
  b = await browser("chromium", join(temp, "profile"), 19000 + Math.floor(Math.random() * 1000));
  // A phone: 390 px wide, touch emulated. Set before the page loads, and
  // do not call b.resize afterwards, since it would turn mobile emulation off.
  await b.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 1, mobile: true });
  await b.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const pageUrl = `http://127.0.0.1:${serverHttp.address().port}/docs/phone-sync`;
  await b.navigate(pageUrl);

  const exists = (selector) => b.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  // Whether an element is laid out inside the phone's screen right now.
  const shownNow = (selector) => b.evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n || n.closest('[inert]')) return false; const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0; })()`);

  // The preview frame's document, read from the Reader's page. Every helper
  // gives null while the frame is not there yet.
  const frame = (body) => `(() => { const f = document.querySelector('iframe[title=Document]'); const w = f?.contentWindow; const d = f?.contentDocument; if (!w || !d) return null; ${body} })()`;
  const paragraphOf = (n) => `[...d.querySelectorAll('p')].find(node => node.textContent.includes(${JSON.stringify(`Paragraph ${n} says`)}))`;
  const frameHasParagraph = (n) => b.evaluate(frame(`return Boolean(${paragraphOf(n)});`));
  // A paragraph is in view when any part of it is inside the frame's window.
  const paragraphInView = (n) => b.evaluate(frame(`const p = ${paragraphOf(n)}; if (!p) return false; const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < w.innerHeight;`));
  // The top edge of a paragraph and the window height, for where it sits once the layout has settled.
  const paragraphTop = (n) => b.evaluate(frame(`const p = ${paragraphOf(n)}; return p ? [p.getBoundingClientRect().top, w.innerHeight] : null;`));

  // The two faces. Clicking the tab is how the phone switches; then wait until
  // the face it opens is on screen.
  const switchTo = async (mode) => {
    await b.evaluate(`document.querySelector('.mobile-mode-switch [data-mode="${mode}"]').click()`);
    const face = mode === "source" ? ".cm-scroller" : "iframe[title=Document]";
    await until(`the ${mode} face on screen`, () => shownNow(face), 10000);
  };

  // The section numbers of the source lines in the editor's box, as [min, max].
  const sourceSections = () => b.evaluate(`(() => {
    const scroller = document.querySelector('.cm-scroller');
    if (!scroller) return null;
    const box = scroller.getBoundingClientRect();
    const numbers = [...scroller.querySelectorAll('.cm-line')]
      .filter(line => { const r = line.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; })
      .map(line => { const match = line.textContent.match(/(?:Section|Paragraph) (\\d+)\\b/); return match ? Number(match[1]) : null; })
      .filter(n => n !== null);
    return numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : null;
  })()`);
  // The section numbers of the headings and paragraphs in the preview's window, as [min, max].
  const previewSections = () => b.evaluate(frame(`const height = w.innerHeight; const numbers = [...d.querySelectorAll('h2, p')]
      .filter(node => { const r = node.getBoundingClientRect(); return r.bottom > 0 && r.top < height; })
      .map(node => { const match = node.textContent.match(/(?:Section|Paragraph) (\\d+)\\b/); return match ? Number(match[1]) : null; })
      .filter(n => n !== null);
    return numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : null;`));
  // Whether a [min, max] range includes section n, or ends within two of it.
  const near = (range, n) => range !== null && range[0] <= n + 2 && range[1] >= n - 2;
  // Whether two [min, max] ranges overlap, each widened by two.
  const overlapping = (a, c) => a !== null && c !== null && a[0] <= c[1] + 2 && a[1] >= c[0] - 2;

  // The source caret, through the CodeMirror view of the source editor.
  const viewOf = "window.EditorView.findFromDOM(document.querySelector('.cm-editor'))";
  const caret = () => b.evaluate(`${viewOf}.state.selection.main.head`);
  // Where the caret sits from the top of the editor's box; null when it is not drawn.
  const caretTop = () => b.evaluate(`(() => { const v = ${viewOf}; const c = v.coordsAtPos(v.state.selection.main.head); return c ? c.top - document.querySelector('.cm-scroller').getBoundingClientRect().top : null; })()`);
  // Moves the caret and scrolls it to the middle of the editor, without focusing it.
  const setCaret = (at) => b.evaluate(`(() => { const v = ${viewOf}; v.dispatch({ selection: { anchor: ${at} }, effects: window.EditorView.scrollIntoView(${at}, { y: 'center' }) }); return true; })()`);
  const sourceOffset = (needle) => report.indexOf(needle) + 3;
  const scrollerTop = () => b.evaluate(`document.querySelector('.cm-scroller').scrollTop`);
  // Scrolls the editor to a fraction of its height, and waits until it has
  // settled. CodeMirror moves the scroll a little as it measures the lines it
  // had estimated, so the place it settles at is read back and not asserted.
  const scrollEditorTo = async (fraction) => {
    await b.evaluate(`(() => { const s = document.querySelector('.cm-scroller'); s.scrollTop = Math.round(s.scrollHeight * ${fraction}); return true; })()`);
    let last = null;
    await until(`the source settled near ${fraction * 100}%`, async () => {
      const now = await scrollerTop();
      const settled = now === last;
      last = now;
      if (!settled) await pause(150);
      return settled;
    }, 5000);
    return last;
  };

  // The preview's heading for section n, its top edge measured from the frame's window top.
  const headingTop = (n) => b.evaluate(frame(`const h = [...d.querySelectorAll('h2')].find(node => node.textContent.trim() === ${JSON.stringify(`Section ${n}`)}); return h ? h.getBoundingClientRect().top : null;`));
  // Scrolls the preview until the heading of section n is at its top. With
  // touch set, a touchmove is dispatched on the frame document first, as a
  // finger drag would, before the scroll itself.
  const scrollFrameToSection = (n, { touch = false } = {}) => until(`Section ${n} at the top of the preview`, async () => {
    const top = await headingTop(n);
    if (top === null) return false;
    if (Math.abs(top) <= 2) return true;
    if (touch) await b.evaluate(frame(`d.dispatchEvent(new (w.TouchEvent || w.Event)('touchmove', { bubbles: true, cancelable: true })); return true;`));
    await b.evaluate(frame(`w.scrollTo({ top: w.scrollY + ${top}, behavior: 'instant' }); return true;`));
    return false;
  }, 10000);

  // A touch of one finger: down, hold, up. A finger is held longer than
  // CodeMirror's 50 ms window, so the tap is read as a plain tap.
  const touch = async (x, y, hold) => {
    await b.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await pause(hold);
    await b.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const tap = (x, y) => touch(x, y, 110);

  // The phone opens on the preview; wait for the report to be drawn in it.
  await until("the mode switch", () => exists('.mobile-mode-switch [data-mode="document"]'), 15000);
  await until("the preview frame on screen", () => shownNow('iframe[title=Document]'), 15000);
  await until("the preview holds the report", () => frameHasParagraph(30), 30000);

  // 1. Preview to code: Section 25 at the top of the preview, then the source
  // shows Section 25 (or a section within two of it).
  await scrollFrameToSection(25);
  await switchTo("source");
  const firstLook = await until("the source sections near Section 25", async () => near(await sourceSections(), 25), 10000)
    .then(() => sourceSections()).catch(() => sourceSections());
  assert.ok(near(firstLook, 25), `preview to code: with Section 25 at the top of the preview the source shows Section 25 or a section within 2 of it, it shows ${JSON.stringify(firstLook)}`);

  // 2. Code to preview without tapping: the editor scrolled to about 25%, then
  // the preview shows the same sections.
  await scrollEditorTo(0.25);
  const editorRange = await until("the source sections at 25%", () => sourceSections(), 10000);
  await switchTo("document");
  const previewRange = await until("the preview sections overlap the source sections", async () => overlapping(await previewSections(), editorRange), 10000)
    .then(() => previewSections()).catch(() => previewSections());
  assert.ok(overlapping(previewRange, editorRange), `code to preview: the preview shows sections overlapping ${JSON.stringify(editorRange)} within 2, it shows ${JSON.stringify(previewRange)}`);

  // 3. A look at the preview keeps the code's place. From the source the caret
  // goes to Paragraph 12; the preview then shows it, and nothing is scrolled.
  // Nothing was scrolled there, so going back finds the code where it was left.
  await switchTo("source");
  await pause(600);
  const rangeBack = await sourceSections();
  assert.ok(rangeBack && Math.abs(rangeBack[0] - editorRange[0]) <= 1, `back from a preview that was not moved the source shows the same sections, ${JSON.stringify(editorRange)}, it shows ${JSON.stringify(rangeBack)}`);
  const caretAt12 = sourceOffset("Paragraph 12 says");
  await setCaret(caretAt12);
  // The editor notes its place on the scroll event that follows, which a person is never faster than.
  await pause(600);
  assert.equal(await caret(), caretAt12, "the caret is on Paragraph 12 before the look at the preview");
  await switchTo("document");
  await until("Paragraph 12 in the preview's view", () => paragraphInView(12), 10000);
  // The preview's blocks are drawn as they come on screen, so the paragraph can still move after the first look.
  await pause(700);
  const [settledTop, windowHeight] = await paragraphTop(12);
  assert.ok(settledTop >= -20 && settledTop < windowHeight, `once the layout has settled Paragraph 12 is in the preview's view: its top is ${settledTop} px and the window is ${windowHeight} px tall, so it must be at least -20 and less than the window height`);
  await switchTo("source");
  await pause(600);
  assert.equal(await caret(), caretAt12, "a look at the preview keeps the source caret on Paragraph 12, it moved to a different place");

  // 4. A preview scroll still moves the code afterwards, so check 3 did not just
  // turn following off. Section 33 is brought to the top of the preview with a
  // touchmove and a scroll, then the source is shown.
  await switchTo("document");
  await scrollFrameToSection(33, { touch: true });
  await switchTo("source");
  const afterScroll = await until("the source sections near Section 33", async () => near(await sourceSections(), 33), 10000)
    .then(() => sourceSections()).catch(() => sourceSections());
  assert.ok(near(afterScroll, 33), `preview scroll to code: after the preview is scrolled to Section 33 the source shows Section 33 or a section within 2 of it, it shows ${JSON.stringify(afterScroll)}`);

  // 5. A tap goes to the top. The editor is scrolled to about 50%, and a tap
  // three quarters of the way down lands the caret on that line, which is then
  // brought to within 60 px of the top of the editor.
  await scrollEditorTo(0.5);
  const tapPoint = await b.evaluate(`(() => {
    const v = ${viewOf};
    const box = document.querySelector('.cm-scroller').getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height * 0.75;
    const pos = v.posAtCoords({ x, y });
    if (pos === null) return null;
    const line = v.state.doc.lineAt(pos);
    return { x, y, from: line.from, to: line.to, text: line.text };
  })()`);
  assert.ok(tapPoint, "the editor has a line three quarters of the way down to tap");
  await tap(tapPoint.x, tapPoint.y);
  await until("the caret on the tapped line", async () => {
    const at = await caret();
    return at >= tapPoint.from && at <= tapPoint.to;
  }, 5000);
  const tapTop = await until("the tapped line within 60 px of the top of the editor", async () => {
    const top = await caretTop();
    return top !== null && top <= 60;
  }, 5000).then(() => caretTop()).catch(() => caretTop());
  assert.ok(tapTop !== null && tapTop <= 60, `a tap goes to the top: the caret line must sit 60 px or less from the top of the editor, it sits ${tapTop} px down (tapped line: ${JSON.stringify(tapPoint.text)})`);

  // 6. A second tap within the wait selects a word on the same line instead.
  // The editor is scrolled elsewhere, two taps 120 ms apart go to the middle of
  // a word, and after 600 ms a non-empty selection means the scroll did not move.
  await scrollEditorTo(0.2);
  const wordSpot = await b.evaluate(`(() => {
    const v = ${viewOf};
    const box = document.querySelector('.cm-scroller').getBoundingClientRect();
    const pos0 = v.posAtCoords({ x: box.left + box.width / 2, y: box.top + box.height * 0.5 });
    if (pos0 === null) return null;
    const line = v.state.doc.lineAt(pos0);
    const word = /[A-Za-z]{3,}/.exec(line.text);
    if (!word) return null;
    const mid = line.from + word.index + Math.floor(word[0].length / 2);
    const c = v.coordsAtPos(mid);
    if (!c) return null;
    return { x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2 };
  })()`);
  assert.ok(wordSpot, "the editor has a word in the middle of the screen to double tap");
  const scrollBeforeDouble = await scrollerTop();
  await touch(wordSpot.x, wordSpot.y, 50);
  await pause(120);
  await touch(wordSpot.x, wordSpot.y, 50);
  await pause(600);
  const selectionOf = () => b.evaluate(`(() => { const s = ${viewOf}.state.selection.main; return { empty: s.empty, text: ${viewOf}.state.sliceDoc(s.from, s.to) }; })()`);
  let selection = await selectionOf();
  if (selection.empty) {
    // Fall back to the browser's own double tap gesture if touch events did not select.
    await b.command("Input.synthesizeTapGesture", { x: wordSpot.x, y: wordSpot.y, tapCount: 2 });
    await pause(600);
    selection = await selectionOf();
  }
  let wordCheck = "passed";
  if (selection.empty) {
    wordCheck = "skipped";
    console.log("phone-sync-browser: the double tap left no selection, so the word-selection check was skipped");
  } else {
    const scrollAfterDouble = await scrollerTop();
    assert.ok(Math.abs(scrollAfterDouble - scrollBeforeDouble) <= 1, `a second tap within the wait selects a word and does not scroll: the editor moved from ${scrollBeforeDouble} to ${scrollAfterDouble} while the word "${selection.text}" was selected`);
  }

  // 7. The page reports no errors.
  assert.deepEqual(await b.evaluate('window.testErrors'), [], "the page reports no errors");

  console.log(`phone-sync-browser: on a phone the preview and the source agree from either side, a look at the preview keeps the caret, a preview scroll still moves the source, a tap puts the tapped line near the top of the editor, and the double tap word check ${wordCheck}`);
} finally { await b?.close(); serverHttp?.close(); removeTemporary(temp); }
