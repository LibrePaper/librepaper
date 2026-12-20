// The Run button of a Quarto document: not offered in a plain browser,
// offered in the desktop app, and nothing runs until it is pressed. Pressing
// it without a Run directory asks for one instead of running. Where the host
// has turned local builds and agents off, neither Run nor the Agent tab is offered.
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
const temp = mkdtempSync(join(tmpdir(), "librepaper-reader-run-code-"));
const entry = join(temp, "entry.js");
const room = join(temp, "room.js");
const out = join(temp, "build");
const reportCoverage = process.env.LIBREPAPER_MOUNTED_COVERAGE === "1";
writeFileSync(room, `
import { LoroDoc, LoroText } from "loro-crdt";

const encode = bytes => btoa(String.fromCharCode(...bytes));
const delayed = new URLSearchParams(location.search).has("delayed");
const markdown = location.pathname === "/docs/markdown-paper";
const server = new LoroDoc();
if (delayed || markdown) {
  const main = markdown ? "main.md" : "main.typ";
  const text = new LoroText();
  text.insert(0, markdown ? "# Markdown preview" : "= Run snapshot");
  server.getMap("files").setContainer(main, text);
  server.getMap("paths").set(main, main);
  if (delayed) server.getMap("assets").set("figure.png", "a".repeat(64));
  server.commit();
}

export function openRoom(_slug, {onMessage, onConnected}) {
  window.roomConnected = onConnected;
  queueMicrotask(() => onConnected(true));
  return {
    send(message) {
      if ((delayed || markdown) && message.type === "doc-open") queueMicrotask(() => {
        const vector = encode(server.oplogVersion().encode());
        const update = encode(server.export({ mode: "update" }));
        onMessage({type:"doc-state", protocol:"librepaper.room.v3", vector, durableVector:vector, updates:[update]});
      });
      return {ok:true};
    },
    sendLive() { return {ok:true}; },
    close() {},
  };
}
`);
writeFileSync(entry, `
import ${JSON.stringify(join(root,"web/src/styles/app.css"))};
window.testErrors = [];
window.addEventListener('error', event => window.testErrors.push(event.message));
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
const account = {name:'Tester',providers:[]};
const params = new URLSearchParams(location.search);
const format = location.pathname === '/docs/markdown-paper' ? 'markdown' : params.get('format') === 'typst' ? 'typst' : 'quarto';
// What the host's switches say: with host=off the server has turned agents and local builds off. The test can also turn them off later, as a host restarting the server would.
let releaseFigure;
const figureReady = new Promise(resolve => { releaseFigure = resolve; });
const hostSwitches = () => (params.get('host') === 'off' || window.hostTurnedOff ? { agents: false, local_builds: false } : {});
globalThis.fetch = async (url, options) => {
  const path = String(url);
  if (path.includes('/__lp/')) {
    (window.lpCalls ||= []).push(path);
    if (params.has('delayed') && path.includes('/run-directory?')) {
      window.runFolderRequested = true;
      return Response.json({path:'/tmp/test-run', exists:true});
    }
    if (path.endsWith('/jobs') && options.method === 'POST') {
      const form = await new Response(options.body, {headers: options.headers}).formData();
      window.runRequest = JSON.parse(await form.get('job').text());
      return Response.json({reason:'test_submission', error:'Test stopped after submission'}, {status:400});
    }
    return Response.json({});
  }
  if (params.has('delayed') && path.includes('/assets/')) {
    if (!path.endsWith('/link')) {
      window.releaseFigure = releaseFigure;
      await figureReady;
    }
    return new Response(null, {status:404});
  }
  if (path.endsWith('/me')) return Response.json(account);
  if (path.endsWith('/config')) return Response.json({ extensions: ['.qmd', '.md', '.typ'], text_extensions: ['.qmd', '.md', '.typ'], asset_extensions: ['.png'], derived_extensions: [], ...hostSwitches() });
  if (path === '/api/documents/paper' || path === '/api/documents/markdown-paper') return Response.json({title:'Run code',created_at:'test',role:'owner',source_format:format,docs_origin:location.origin});
  if (path.endsWith('/frame')) return Response.json({token:'frame-token',until:9999999999});
  if (path.endsWith('/chat')) return Response.json({id:'chat',token:'private'});
  if (path.includes('/comments')) return {ok:true,json:async()=>({comments:[]})};
  return {ok:false,json:async()=>({})};
};
const { update, writeDefaultPreview, buildPreferenceUser } = await import(${JSON.stringify(join(root,"web/src/lib/build-preferences.js"))});
// This person's stored Typst preference: this computer renders Typst (Run code is offered).
const scope = {origin: location.origin, user: buildPreferenceUser(account)};
if (params.get('local') === '1') update(scope, 'typst', {backend:'local'});
if (params.has('delayed')) writeDefaultPreview(scope, 'typst', 'pdf');
const { default: Reader } = await import(${JSON.stringify(join(root,"web/src/components/Reader.svelte"))});
const { mount } = await import(${JSON.stringify(join(root,"web/node_modules/svelte/src/index-client.js"))});
mount(Reader, {target:document.body});
`);
let serverHttp, b;
try {
  const bundle = await build({ configFile:false, define: KATEX_DEFINE, root:join(root,"web"), resolve:{alias:loroAlias}, plugins:[tailwindcss(), svelte(), {name:"mock-room", enforce:"pre", resolveId(id){ if(id === '../lib/room.js' || id === '../room.js' || id.endsWith('/src/lib/room.js')) return room; }}], build:{outDir:out,emptyOutDir:true,sourcemap:reportCoverage ? "hidden" : false,lib:{entry,formats:["es"],fileName:()=>"check.js"}}, logLevel:"error" });
  serverHttp=createServer((req,res)=>{
    if (serveKatex(req, res)) return;
    const path = req.url.split("?")[0];
    if(path === "/docs/paper" || path === "/docs/markdown-paper") {
      const desktop = new URL(req.url, "http://localhost").searchParams.get("desktop") === "1";
      const desktopScript = desktop
        ? '<script>window.__LIBREPAPER_DESKTOP__ = Object.freeze({ base: location.origin + "/__lp/", version: "test", protocol: { oldest: 3, current: "3.5.0" } });</script>'
        : "";
      res.setHeader("content-type","text/html");
      res.end('<!doctype html><html data-theme="librepaper"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/librepaper-web.css"></head><body>' + desktopScript + '<script type="module" src="/check.js"></script></body></html>');
      return;
    }
    if(req.url.startsWith('/raw/')) { res.setHeader('content-type','text/html'); res.end('<body>Preview</body>'); return; }
    const file=join(out,path.slice(1));
    try { res.setHeader("content-type",contentType(file));res.end(readFileSync(file)); }
    catch { res.statusCode=404;res.end(); }
  });
  await new Promise((resolve,reject)=>{serverHttp.once("error",reject);serverHttp.listen(0,"127.0.0.1",resolve)});
  b=await browser("chromium",join(temp,"profile"),20000+Math.floor(Math.random()*1000));
  const origin = `http://127.0.0.1:${serverHttp.address().port}`;
  const coverage = reportCoverage
    ? await (await import("../helpers/mounted-coverage.mjs")).startMountedCoverage(b.command, {
      origin, out, bundle, sourceDir: join(root, "web/src"),
    })
    : null;
  const navigate = async (url) => {
    await coverage?.take();
    await b.navigate(url);
  };
  const plainUrl = `${origin}/docs/paper`;
  const desktopUrl = `${origin}/docs/paper?desktop=1`;
  await b.resize(1280,900);

  const runButton = `[role=group][aria-label="Run code"] button[data-tip]`;
  const runButtonExists = () => b.evaluate(`Boolean(document.querySelector('${runButton}'))`);
  const switchExists = () => b.evaluate(`Boolean(document.querySelector('button[role=switch][aria-label="Run code"]'))`);
  const agentTabExists = () => b.evaluate(`Boolean(document.querySelector('.rail-item button[aria-label="Agent"]'))`);
  const renderCalls = () => b.evaluate(`(window.lpCalls || []).filter((path) => path.includes("/jobs")).length`);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  const clickAt = async ({ x, y }) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await b.command("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
    }
  };
  const viewMenu = '[data-menubar=view]';
  const formatItem = (format) => `[data-part=item][data-value="format-${format}"]`;
  const centerOf = (selector) => b.evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(selector)});
    if (!item) return null;
    const r = item.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return item.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
  })()`);
  const openView = async () => {
    await clickAt(await until("View menu ready", () => centerOf(viewMenu), 10000));
    await until('the View menu displays its format choices', async () => Boolean(await centerOf(formatItem('html'))), 5000);
  };
  const checkedFormat = (format) => b.evaluate(`document.querySelector(${JSON.stringify(formatItem(format))})?.querySelector('.menuitem-check')?.textContent.trim() === '✓'`);
  const pdfMenuState = () => b.evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(formatItem('pdf'))});
    if (!item) return null;
    return {
      disabled: item.hasAttribute('data-disabled') || item.getAttribute('aria-disabled') === 'true',
      tooltip: item.getAttribute('data-tip'),
    };
  })()`);

  // Case 1: a plain browser has no computer to run code on, so Run is not offered.
  await navigate(plainUrl);
  await until('the page joined its room',()=>b.evaluate('typeof window.roomConnected === "function"'),10000);
  await settle();
  assert.equal(await runButtonExists(),false,'Run is not offered in a browser');

  // Check Quarto before the Typst scenario writes a project to offline storage.
  await openView();
  await until('the PDF menu identifies the Quarto desktop requirement', async () =>
    (await pdfMenuState())?.tooltip === "Quarto's PDF needs the desktop app.", 5000);
  assert.deepEqual(await pdfMenuState(), {
    disabled: true,
    tooltip: "Quarto's PDF needs the desktop app.",
  });
  assert.deepEqual(await b.evaluate('window.testErrors'),[]);

  // Plain Markdown can use the browser PDF renderer without local builds.
  await navigate(`${origin}/docs/markdown-paper`);
  await until('the Markdown document joined its room', () => b.evaluate('typeof window.roomConnected === "function"'), 10000);
  await openView();
  assert.deepEqual(await pdfMenuState(), { disabled: false, tooltip: null }, 'Markdown PDF is available in the browser');
  assert.deepEqual(await b.evaluate('window.testErrors'), []);

  // Case 2: the desktop app offers Run in place of the switch, and opening the
  // document runs nothing.
  await navigate(desktopUrl);
  await until('Run button in the desktop app',runButtonExists,10000);
  await until('Agent tab in the desktop app', agentTabExists, 10000);
  assert.equal(await agentTabExists(), true, 'the desktop app offers the Agent tab');
  assert.equal(await switchExists(),false,'a Quarto document has no Run code switch');
  await settle();
  assert.equal(await renderCalls(),0,'opening a Quarto document runs nothing on this computer');

  await openView();
  assert.deepEqual(await pdfMenuState(), { disabled: false, tooltip: null });
  await clickAt(await until("View menu ready", () => centerOf(viewMenu), 10000));

  // Case 3: Run without a Run directory asks for one and runs nothing.
  await b.evaluate(`document.querySelector('${runButton}').click()`);
  await until('Run directory dialog',()=>b.evaluate(`[...document.querySelectorAll('[role=dialog]')].some((d) => d.textContent.includes("Choose a Run directory"))`),5000);
  assert.equal(await renderCalls(),0,'Run without a folder runs nothing');

  // Case 4: a Typst document left to the browser is not offered Run, so the
  // desktop app shows neither the Run button nor the switch, and nothing runs.
  // This runs before case 5 because the stored preference persists in this
  // browser profile.
  await navigate(`${origin}/docs/paper?desktop=1&format=typst`);
  await until('the Typst page joined its room',()=>b.evaluate('typeof window.roomConnected === "function"'),10000);
  await settle();
  assert.equal(await runButtonExists(),false,'a Typst document rendered in the browser is not offered Run');
  assert.equal(await switchExists(),false,'a Typst document rendered in the browser has no Run code switch');
  assert.equal(await renderCalls(),0,'opening a Typst document rendered in the browser runs nothing');

  // Case 5: this computer renders Typst (stored preference backend "local"),
  // so the Run button replaces the switch, and opening the document runs nothing.
  await navigate(`${origin}/docs/paper?desktop=1&format=typst&local=1`);
  await until('Run button for a Typst document on this computer',runButtonExists,10000);
  assert.equal(await switchExists(),false,'a Typst document has no Run code switch');
  await settle();
  assert.equal(await renderCalls(),0,'opening a Typst document runs nothing on this computer');

  // Case 6: Run without a Run directory asks for one and runs nothing, as for Quarto.
  await b.evaluate(`document.querySelector('${runButton}').click()`);
  await until('Run directory dialog for Typst',()=>b.evaluate(`[...document.querySelectorAll('[role=dialog]')].some((d) => d.textContent.includes("Choose a Run directory"))`),5000);
  assert.equal(await renderCalls(),0,'Run on a Typst document without a folder runs nothing');

  // Case 7: the host has turned agents and local builds off. The desktop app
  // offers neither Run nor the Agent tab, even for a Typst document this
  // computer was set to render, and nothing runs.
  await navigate(`${origin}/docs/paper?desktop=1&format=typst&local=1&host=off`);
  await until('the Typst page under a host with both switches off joined its room',()=>b.evaluate('typeof window.roomConnected === "function"'),10000);
  await until('the rail under a host with both switches off',()=>b.evaluate(`Boolean(document.querySelector('.rail-item button'))`),10000);
  await settle();
  assert.equal(await runButtonExists(),false,'no Run where the host has turned local builds off');
  assert.equal(await switchExists(),false,'and no Run code switch');
  assert.equal(await agentTabExists(),false,'no Agent tab where the host has turned agents off');
  assert.equal(await renderCalls(),0,'and nothing runs on this computer');

  // The same for Quarto: no Run for a Quarto document either.
  await navigate(`${origin}/docs/paper?desktop=1&host=off`);
  await until('the Quarto page under a host with both switches off joined its room',()=>b.evaluate('typeof window.roomConnected === "function"'),10000);
  await until('the rail under a host with both switches off',()=>b.evaluate(`Boolean(document.querySelector('.rail-item button'))`),10000);
  await settle();
  assert.equal(await runButtonExists(),false,'no Run for a Quarto document either');

  // Case 8: the host turns both switches off while the page is open. When the
  // connection comes back, as after a server restart, the page reads the rules
  // again and stops offering Run and the Agent tab.
  await b.evaluate('localStorage.clear()');
  await navigate(desktopUrl);
  await until('Run button before the host turns it off',runButtonExists,10000);
  await until('Agent tab before the host turns it off',agentTabExists,10000);
  await until('the page joined its room before the host turns it off',()=>b.evaluate('typeof window.roomConnected === "function"'),10000);
  await settle();
  await b.evaluate('window.hostTurnedOff = true; window.roomConnected(false); window.roomConnected(true);');
  await until('Run gone once the page reconnected',async()=>!(await runButtonExists()),10000);
  await until('Agent tab gone once the page reconnected',async()=>!(await agentTabExists()),10000);

  // Case 9: changing the preview format while the run gathers its project
  // figures leaves the pending desktop job on the format selected at Run.
  await navigate(`${desktopUrl}&format=typst&local=1&delayed=1`);
  await until('the project and Run folder are loaded', async () => (await runButtonExists()) &&
    b.evaluate('window.runFolderRequested && typeof window.releaseFigure === "function"'), 10000);
  await b.evaluate(`document.querySelector('${runButton}').click()`);
  await until('Run waits for its figure', () => b.evaluate('Boolean(document.querySelector(".run-main .run-spin"))'), 5000);
  assert.equal(await renderCalls(), 0, 'no job has started with the figure still pending');

  await openView();
  assert.equal(await checkedFormat('pdf'), true, 'the preview starts in PDF');
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(formatItem('html'))}).hasAttribute('data-disabled')`), false, 'HTML is available for this preview');
  await clickAt(await centerOf(formatItem('html')));
  await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  if (!(await centerOf(formatItem('html')))) await openView();
  assert.equal(await checkedFormat('html'), true, 'the preview switches to HTML during Run');
  await b.evaluate('window.releaseFigure()');
  await until('the prepared run reaches the desktop bridge', () => b.evaluate('Boolean(window.runRequest)'), 10000);
  assert.equal(await b.evaluate('window.runRequest.output'), 'pdf', 'Run uses the output captured before gathering figures');

  assert.deepEqual(await b.evaluate('window.testErrors'),[]);
  if (coverage) await coverage.report("run-code-browser", "components/Reader.svelte");
  console.log("run-code-browser: not offered in a browser, offered in the desktop app, nothing runs until Run, Run asks for a folder; Typst is offered Run only when this computer renders it; a host with both switches off gets neither Run nor the Agent tab; a host that turns them off is obeyed when the page reconnects; a pending Run retains its output format");
} finally { await b?.close(); serverHttp?.close(); removeTemporary(temp); }
