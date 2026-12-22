// Exercise the real Reader, sidebar, history controls and CodeMirror together.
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
const temp = mkdtempSync(join(tmpdir(), "librepaper-history-reader-"));
const entry = join(temp, "entry.js"), room = join(temp, "room.js"), out = join(temp, "build");
const sources = ["<p>first red draft</p>", "<p>second blue draft</p>", "<p>third green draft</p>",
  "<p>routine fourth</p>", "<p>routine fifth</p>", "<p>routine sixth</p>"];
const current = "<p>current purple draft</p>";
const crlfSource = "<p>keep this line</p>\r\n<p>needle and needle</p>\r\n<p>keep this too</p>";
const rowSource = crlfSource.replace("keep this too", "keep this needle too");
const otherSource = "<p>another needle</p>";
const points = sources.map((text, i) => ({
  sha: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  at: `2026-09-10T09:0${i}:00Z`, seq: i + 1, by: "Editor", why: i > 2 ? "quiet" : "label",
  label: ["Original", "Blah blah", "Latest label"][i] || "", changed: ["main.html"],
  texts: { "main.html": text }, files: { "main.html": { kind: "text" } },
}));
for (let i = 1; i < points.length; i++) points[i].parent = points[i - 1].sha;

writeFileSync(room, `
import { LoroDoc, LoroText } from "loro-crdt";
const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const server = new LoroDoc();
const replaceFixture = new URLSearchParams(location.search).has('search-replace-crlf');
const rowFixture = new URLSearchParams(location.search).has('search-replace-row');
const sourceKey = rowFixture ? 'history-test-row-source' :
  replaceFixture ? 'history-test-replace-source' : 'history-test-source';
const saved = localStorage.getItem(sourceKey);
if (saved) server.import(decode(saved));
let text = server.getMap('files').get('main');
if (!text) {
  text = server.getMap('files').setContainer('main', new LoroText());
  text.insert(0, rowFixture ? ${JSON.stringify(rowSource)} : replaceFixture ? ${JSON.stringify(crlfSource)} : ${JSON.stringify(current)});
  server.getMap('paths').set('main', 'main.html');
  if (rowFixture) {
    const other = server.getMap('files').setContainer('other', new LoroText());
    other.insert(0, ${JSON.stringify(otherSource)});
    server.getMap('paths').set('other', 'notes.html');
  }
  server.commit();
}
const persist = () => localStorage.setItem(sourceKey, encode(server.export({ mode: "update" })));
persist();
let updateSub = server.subscribeLocalUpdates(() => persist());
export function openRoom(_slug, {onMessage, onConnected}) {
  // The commit is not a formality: updates leave on a commit, so an append
  // without one changes the mock and tells nobody.
  window.historyLive = { source: () => text.toString(), append: value => { text.insert(text.length, value); server.commit(); } };
  let updateSub2 = server.subscribeLocalUpdates(update => onMessage({type:'doc-update', update:encode(update)}));
  queueMicrotask(() => onConnected(true));
  return { send(message) {
    if (message.type === 'doc-open') setTimeout(() => onMessage({type:'doc-state',protocol:'librepaper.room.v3',vector:encode(server.oplogVersion().encode()),durableVector:encode(server.oplogVersion().encode()),updates:[encode(server.export({ mode: "update" }))]}), location.search.includes('slowjoin') ? 350 : 0);
    if (message.type === 'doc-update') {
      server.import(decode(message.update));
      persist();
      const vector = encode(server.oplogVersion().encode());
      queueMicrotask(() => {
        onMessage({type:'doc-ack', upTo:message.seq});
        onMessage({type:'doc-durable', vector});
      });
    }
    return {ok:true};
  }, sendLive() { return {ok:true}; }, close() { updateSub2?.(); } };
}`);
writeFileSync(entry, `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import { EditorView } from ${JSON.stringify(join(root, "web/node_modules/@codemirror/view/dist/index.js"))};
window.readHistoryTestEditor = () => {
  const element = document.querySelector(".cm-editor");
  return element ? EditorView.findFromDOM(element) : null;
};
window.testErrors=[];
addEventListener('error', event => window.testErrors.push(event.error?.stack || event.message));
addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
const {mount}=await import(${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))});
if (location.search.includes('search-replace-failure')) {
  const {default: Search}=await import(${JSON.stringify(join(root, "web/src/components/reader/Search.svelte"))});
  const {applySearchReplacements}=await import(${JSON.stringify(join(root, "web/src/lib/project-search.js"))});
  const texts = {one:'head\\r\\nneedle', two:'needle', other:'unmatched'};
  window.replaceAttempts = [];
  mount(Search, {target:document.body, props:{
    files:[{id:'one',path:'a.md'}, {id:'two',path:'b.md'}, {id:'other',path:'c.md'}],
    textsFor:() => texts,
    canReplace:true,
    seed:{text:'needle',n:1},
    onreplaceall:async (targets, options, replacement) => {
      // Model Source normalizing the first file while replacement awaits setup.
      await Promise.resolve();
      texts.one = 'head\\nneedle';
      texts.other = 'needle';
      if (location.search.includes('peer-change')) texts.two += ' plus a peer edit';
      window.replaceScope = targets.map(({id}) => id);
      window.replaceOutcome = applySearchReplacements(targets, options, replacement, (id) => texts[id], (id, edits) => {
        window.replaceOffsets = edits.map(({from}) => from);
        window.replaceAttempts.push(id);
        return {accepted: id !== 'one', committed: id !== 'one'};
      });
    },
  }});
} else {
  const {default: Reader}=await import(${JSON.stringify(join(root, "web/src/components/Reader.svelte"))});
  mount(Reader,{target:document.body});
}
`);
let http, tab;
let delayedSha = "";
const delayed = [];
const failed = new Set();
const json = (response, value, status = 200) => {
  response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value));
};
try {
  await build({ configFile:false, define: KATEX_DEFINE, root:join(root, "web"), resolve:{alias:loroAlias}, plugins:[tailwindcss(), svelte(), {
    name:"history-test-room", enforce:"pre", resolveId(id) {
      if (id === "../lib/room.js" || id === "../room.js" || id.endsWith("/src/lib/room.js")) return room;
    },
  }], build:{outDir:out,emptyOutDir:true,minify:false,lib:{entry,formats:["es"],fileName:()=>"check.js",cssFileName:"check"}}, logLevel:"error" });
  let createdAt = "history-test";
  http = createServer((request, response) => {
    if (serveKatex(request, response)) return;
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/api/me") return json(response, {name:"Editor",providers:[]});
    if (url.pathname === "/api/documents/paper") return json(response, {
      title:"History test", created_at:createdAt, role:"owner", source_format:"html",
      docs_origin:`http://${request.headers.host}`, can_see_sharing:true, can_moderate:true,
    });
    if (url.pathname === "/api/documents/paper/share") return json(response, {links:[],tokens:[]});
    if (url.pathname === "/api/documents/paper/authors") return json(response, {authors:[]});
    if (url.pathname === "/api/documents/paper/history") {
      // The manifest wire is `document_labels` now: `label_wire` in
      // crates/librepaper-server/src/server/history.rs names each row
      // `{sha, sequence, at, by, label, reason, tree_sha, frontier,
      // archive_status}` inside a `labels` array, not `checkpoints` (old name). There is
      // no per-row `changed` any more (a manifest is a moment, not a diff;
      // src/lib/history.js's own comment on `fromWire` says so).
      const wire = point => ({
        sha: point.sha, sequence: point.seq, at: point.at, by: point.by,
        label: point.label, reason: point.why, tree_sha: `tree-${point.sha}`,
        frontier: "", archive_status: "none",
      });
      const list = points.map(wire).reverse();
      const page = url.searchParams.has('after') ? {labels:list.slice(-1)} : {labels:list.slice(0, -1),next_cursor:2};
      return json(response, {slug:"paper", ...page});
    }
    if (url.pathname.startsWith("/api/documents/paper/history/")) {
      const point = points.find(point => url.pathname.endsWith(point.sha));
      if (!point || failed.has(point.sha)) return json(response, {error:"Label unavailable"}, 404);
      // The real label endpoint omits parent and seq; ancestry and
      // ordering live in the list, and it names the reason field `reason`,
      // not `why` (history.js normalizes on the way in, not the way out).
      const {parent, seq, changed, why, ...rest} = point;
      const payload = {...rest, reason: why, tree_sha: `tree-${point.sha}`, source_format: "html"};
      if (point.sha === delayedSha) { delayed.push(() => json(response, payload)); return; }
      return json(response, payload);
    }
    if (url.pathname.startsWith("/raw/")) { response.setHeader("content-type", "text/html"); return response.end("<!doctype html><body></body>"); }
    if (url.pathname === "/docs/paper") {
      response.setHeader("content-type", "text/html");
      return response.end('<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/check.css"></head><body><script type="module" src="/check.js"></script></body></html>');
    }
    try {
      const file = join(out, url.pathname.slice(1));
      response.setHeader("content-type", contentType(file)); response.end(readFileSync(file));
    } catch { response.statusCode = 404; response.end(); }
  });
  await new Promise((resolve, reject) => { http.once("error", reject); http.listen(0, "127.0.0.1", resolve); });
  const origin = `http://127.0.0.1:${http.address().port}`;
  tab = await browser(process.argv.includes('firefox') ? 'firefox' : 'chromium', join(temp, "profile"), 35000 + Math.floor(Math.random() * 1000));
  await tab.resize(1400, 900); await tab.navigate(`${origin}/docs/paper`);
  await until("initial current source", () => tab.evaluate(`document.querySelector('.cm-content')?.textContent.includes('current purple')`), 10000);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  await until("label timeline", () => tab.evaluate(`Boolean(document.querySelector('[data-sha="${points[1].sha}"]'))`), 10000);
  // The first page holds every version but the oldest. The rest is read when
  // somebody asks for it.
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('[data-sha="${points[0].sha}"]'))`), false, 'older pages wait to be asked for');
  await tab.evaluate(`document.querySelector('.hx-older button').click()`);
  await until("older page", () => tab.evaluate(`Boolean(document.querySelector('[data-sha="${points[0].sha}"]'))`), 10000);
  const row = (sha) => `document.querySelector('[data-sha="${sha}"] button[data-nav]')`;
  const press = async index => {
    const sha = points[index].sha;
    const position = await tab.evaluate(`(() => {
      const row = ${row(sha)};
      row.scrollIntoView({block:'nearest'});
      const box = row.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
      if (document.elementFromPoint(x,y)?.closest('button') !== row) throw new Error('Label row is obscured');
      return {x,y};
    })()`);
    if (tab.command) {
      await tab.command('Input.dispatchMouseEvent', {type:'mousePressed',...position,button:'left',clickCount:1});
      await tab.command('Input.dispatchMouseEvent', {type:'mouseReleased',...position,button:'left',clickCount:1});
    } else {
      await tab.evaluate(`document.elementFromPoint(${position.x},${position.y}).closest('button').click()`);
    }
  };
  const select = async index => {
    await press(index);
    await until(`selected ${points[index].label}`, () => tab.evaluate(`${row(points[index].sha)}?.getAttribute('aria-current') === 'true'`), 3000);
  };
  const expectDiff = async (left, right) => {
    await until("expected source comparison", () => tab.evaluate(`(() => {
      const a = document.querySelector('.cm-merge-a .cm-content')?.textContent;
      const b = document.querySelector('.cm-merge-b .cm-content')?.textContent;
      return a === ${JSON.stringify(left)} && b === ${JSON.stringify(right)};
    })()`), 4000);
  };
  // Choosing a version compares it with the live source: what has changed
  // since that version. That is the Latest setting; the default is Previous.
  const selectChange = async index => {
    await select(index);
    await expectDiff(sources[index], current);
  };
  const switchButton = name => `[...document.querySelectorAll('.history-compare-with button')].find(button => button.textContent.trim() === ${JSON.stringify(name)})`;
  const switchPressed = name => tab.evaluate(`${switchButton(name)}?.getAttribute('aria-pressed')`);
  // Switches to Latest when the comparison is open, and does nothing otherwise.
  const useLatest = () => tab.evaluate(`${switchButton('Latest')}?.click()`);
  // By default a version is compared with the one before it, and the Restore
  // button restores the version clicked, not the older end.
  await select(1);
  await expectDiff(sources[0], sources[1]);
  assert.equal(await switchPressed('Previous'), 'true', 'Previous is the default');
  const endLabel = which => tab.evaluate(`document.querySelector('.history-endpoint[data-tip="Change ${which} version"] .history-endpoint-label')?.textContent.trim() || ''`);
  const clickedName = await endLabel('newer'), olderName = await endLabel('older');
  const restoreTitle = await tab.evaluate(`document.querySelector('.history-restore')?.getAttribute('data-tip') || ''`);
  assert.ok(restoreTitle.includes(clickedName) && !restoreTitle.includes(olderName), `restore names the clicked version, title: ${restoreTitle}`);
  await tab.evaluate(`${switchButton('Latest')}.click()`);
  await until('Latest is chosen', async () => (await switchPressed('Latest')) === 'true', 3000);
  await expectDiff(sources[1], current);
  console.log('history reader: a version is compared with the one before it by default, and Latest compares it with the live source');
  // The host scrolls; an editor scroller would take the wheel and scroll nothing.
  assert.equal(await tab.evaluate(`getComputedStyle(document.querySelector(".cm-merge-b .cm-scroller")).overflowY`), "visible");
  await selectChange(0);
  await selectChange(2);
  await selectChange(0);
  console.log("history reader: repeated label selection updates both source endpoints");
  // The last three of these are autosaves in a row, which the panel gathers
  // into one editing session. Opening it reaches the rest of them.
  // That grouping is the panel's own and is checked in history-panel-browser.mjs.
  await tab.evaluate(`document.querySelector('[data-type="editing"] button[aria-expanded="false"]')?.click()`);
  // The live project has its own Latest row. Clicking it shows the newest
  // stored version against the live document.
  assert.equal(await tab.evaluate(`document.querySelector('.hx-current .hx-ell')?.textContent.trim()`), 'Latest');
  await tab.evaluate(`document.querySelector('li.hx-current button').click()`);
  await expectDiff(sources.at(-1), current);
  await selectChange(1);
  console.log('history reader: the Latest row, and a version against the live document');
  // Older and Newer are the two ends of the comparison. A button for each end
  // in the header starts choosing it, and the next version clicked in the
  // timeline replaces it.
  const endpoint = which => `document.querySelector('.history-endpoint[data-tip="Change ${which} version"]')`;
  const pressed = which => tab.evaluate(`${endpoint(which)}.getAttribute('aria-pressed')`);
  const bar = () => tab.evaluate(`document.querySelector('.hx-select')?.textContent.replace(/\\s+/g, ' ').trim() || ''`);
  // Escape from a timeline row, where the focus is while choosing a version.
  const escapeFrom = async index => tab.evaluate(`(() => { const row = ${row(points[index].sha)}; row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); })()`);
  assert.equal(await tab.evaluate(`document.querySelectorAll('.history-workspace select[aria-label^="Older version"], .history-workspace select[aria-label^="Newer version"]').length`), 0, 'the endpoints are buttons, not selects');
  await selectChange(2);
  assert.equal(await pressed("older"), "false");
  assert.equal(await bar(), "", "no selection bar before choosing");
  // Escape cancels the choice and leaves the comparison alone.
  await tab.evaluate(`${endpoint("older")}.click()`);
  await until('older endpoint is being chosen', async () => (await pressed("older")) === "true", 3000);
  assert.equal(await pressed("newer"), "false");
  assert.ok((await bar()).includes("Select an older version"), `bar prompts for an older version, says: ${await bar()}`);
  await escapeFrom(2);
  await until('Escape ends the selection', async () => (await pressed("older")) === "false" && (await bar()) === "", 3000);
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('.history-workspace')) && Boolean(document.querySelector('.comparison-bar'))`), true, 'Escape while choosing does not close the comparison');
  await expectDiff(sources[2], current);
  // Choosing an older version replaces the older end and ends the selection.
  await tab.evaluate(`${endpoint("older")}.click()`);
  await until('older endpoint is being chosen again', async () => (await pressed("older")) === "true", 3000);
  await select(0);
  await expectDiff(sources[0], current);
  await until('choosing ends the selection', async () => (await pressed("older")) === "false" && (await bar()) === "", 3000);
  // Choosing the newer end puts the version there.
  await tab.evaluate(`${endpoint("newer")}.click()`);
  await until('newer endpoint is being chosen', async () => (await pressed("newer")) === "true", 3000);
  assert.ok((await bar()).includes("Select a newer version"), `bar prompts for a newer version, says: ${await bar()}`);
  await select(1);
  await expectDiff(sources[0], sources[1]);
  assert.equal(await pressed("newer"), "false");
  // A version later than the newer end swaps the two into time order.
  await tab.evaluate(`${endpoint("older")}.click()`);
  await until('older endpoint is being chosen for a later version', async () => (await pressed("older")) === "true", 3000);
  await select(2);
  await expectDiff(sources[1], sources[2]);
  assert.equal(await tab.evaluate(`[...document.querySelectorAll('.history-workspace button')].some(button => button.textContent.trim() === 'Swap')`), false, 'there is no Swap');
  console.log("history reader: older and newer are chosen in the header");
  // Two versions: the first pick and the second pick are any two rows, and
  // they are compared in time order.
  await useLatest();
  await tab.evaluate(`${switchButton('Two versions')}.click()`);
  await until('the first version is asked for', async () => (await bar()).includes('Select the first version'), 3000);
  await press(0);
  await until('the second version is asked for', async () => (await bar()).includes('Select the version to compare it with'), 3000);
  await press(2);
  await expectDiff(sources[0], sources[2]);
  await until('the two-version choice is done', async () => (await bar()) === '', 3000);
  console.log("history reader: two versions are compared with each other");
  // The bar names the comparison. Close, and then Escape, end it and give the
  // editor area back as it was.
  assert.equal(await tab.evaluate(`document.querySelector('.comparison-says')?.textContent || ""`), "Version history");
  await tab.evaluate(`[...document.querySelectorAll('.comparison-bar button')].find(b => b.textContent.trim() === 'Close').click()`);
  await until('closing a comparison restores the live source', () => tab.evaluate(`!document.querySelector('.history-workspace') && !document.querySelector('.comparison-bar') && document.querySelectorAll('.cm-content').length === 1 && document.querySelector('.cm-content').textContent === ${JSON.stringify(current)}`), 4000);
  const pendingEdit = current.replace("purple", "orange");
  await tab.evaluate(`(() => {
    const view = window.liveEditorBeforeHistory = window.readHistoryTestEditor();
    const from = view.state.doc.toString().indexOf("purple");
    view.dispatch({ changes: { from, to: from + 6, insert: "orange" } });
  })()`);
  await until('live text edit', () => tab.evaluate(`window.readHistoryTestEditor().state.doc.toString() === ${JSON.stringify(pendingEdit)} && window.historyLive.source() === ${JSON.stringify(pendingEdit)}`), 3000);
  await select(1);
  await until('history replaces the edited view', () => tab.evaluate(`Boolean(document.querySelector('.history-workspace')) && !window.liveEditorBeforeHistory.dom.isConnected`), 3000);
  await tab.evaluate(`[...document.querySelectorAll('.comparison-bar button')].find(b => b.textContent.trim() === 'Close').click()`);
  await until('live editor remounts with the committed edit', () => tab.evaluate(`!document.querySelector('.history-workspace') && window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(pendingEdit)}`), 3000);
  assert.equal(await tab.evaluate(`window.readHistoryTestEditor() === window.liveEditorBeforeHistory`), false);
  await tab.evaluate(`(() => {
    const view = window.readHistoryTestEditor();
    const mac = /Mac/.test(navigator.platform);
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {key:'z', code:'KeyZ', ctrlKey:!mac, metaKey:mac, bubbles:true, cancelable:true}));
    delete window.liveEditorBeforeHistory;
  })()`);
  await until('undo restores the edit made before history', () => tab.evaluate(`window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(current)} && window.historyLive.source() === ${JSON.stringify(current)}`), 3000);
  // After a pencil pick or a pair the setting is not Latest, so switch back if a comparison is open.
  await select(1);
  await useLatest();
  await expectDiff(sources[1], current);
  // The first Escape only leaves a selection; a second one closes the comparison.
  await tab.evaluate(`${endpoint("older")}.click()`);
  await until('selecting before Escape', async () => (await pressed("older")) === "true", 3000);
  await escapeFrom(1);
  await until('first Escape cancels the selection', async () => (await pressed("older")) === "false", 3000);
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('.comparison-bar'))`), true, 'the comparison survives the first Escape');
  await tab.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until('Escape closes a comparison', () => tab.evaluate(`!document.querySelector('.comparison-bar') && !document.querySelector('.history-workspace')`), 4000);
  console.log("history reader: close and Escape restore the editor area");
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="Files"]').click()`);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  // Opening history shows its list and leaves the editor area alone: the live
  // source stays, and no comparison is started until a version is chosen.
  await until('reopening history leaves the live source alone', () => tab.evaluate(`!document.querySelector('.history-workspace') && !document.querySelector('.comparison-bar') && document.querySelectorAll('.cm-content').length === 1 && document.querySelector('.cm-content').textContent === ${JSON.stringify(current)}`), 4000);
  // Opening history again closes the session, and a version in it is reached
  // by opening it.
  await tab.evaluate(`document.querySelector('[data-type="editing"] button[aria-expanded="false"]')?.click()`);
  await select(4);
  await useLatest();
  await expectDiff(sources[4], current);
  console.log('history reader: every version is reachable, gathered or not');

  failed.add(points[0].sha);
  await select(0);
  await until('failed label is visible', () => tab.evaluate(`Boolean(document.querySelector('.history-workspace [role="alert"]'))`), 3000);
  assert.equal(await tab.evaluate(`document.querySelectorAll('.history-workspace .cm-content').length`), 0, 'a failed selection does not leave the previous label displayed');
  failed.delete(points[0].sha);
  await tab.evaluate(`document.querySelector('.history-workspace [role="alert"] button').click()`);
  await until('retry restores selected source', () => tab.evaluate(`document.querySelector('.cm-merge-a .cm-content')?.textContent === ${JSON.stringify(sources[0])}`), 3000);

  delayedSha = points[1].sha;
  await select(1);
  await until('delayed label request', async () => delayed.length > 0, 3000);
  await tab.evaluate(`document.querySelector('iframe[title="Document"]')?.contentWindow.eval("parent.postMessage({type:'ready'}, '*')")`);
  assert.equal(await tab.evaluate(`document.querySelectorAll('.history-workspace .cm-content').length`), 0, 'loading a label clears the old source');
  await select(2);
  delayedSha = ''; delayed.splice(0).forEach(release => release());
  await until('latest click wins', () => tab.evaluate(`document.querySelector('.cm-merge-a .cm-content')?.textContent === ${JSON.stringify(sources[2])}`), 3000);

  delayedSha = points[1].sha;
  await select(1);
  await until('request before leaving history', async () => delayed.length > 0, 3000);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="Files"]').click()`);
  delayedSha = ''; delayed.splice(0).forEach(release => release());
  await until('live editor after leaving history', () => tab.evaluate(`!document.querySelector('.history-workspace') && document.querySelector('.cm-content')?.textContent === ${JSON.stringify(current)}`), 3000);
  console.log('history reader: loading, errors, retry, out-of-order responses, and leaving history');

  await tab.navigate(`${origin}/docs/paper?slowjoin=1`);
  await until("initial current source after reload", () => tab.evaluate(`document.querySelector('.cm-content')?.textContent.includes('current purple')`), 10000);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  await until("label timeline after reload", () => tab.evaluate(`Boolean(document.querySelector('[data-sha="${points[1].sha}"]'))`), 10000);
  // A reload starts on the default, Previous, so switch to Latest first.
  await select(1);
  await useLatest();
  await expectDiff(sources[1], current);
  assert.equal(await tab.evaluate(`document.querySelector('.reader')?.classList.contains('no-preview')`), true, 'history hides the preview');
  assert.equal(await tab.evaluate(`window.historyLive.source()`), current, 'a comparison never modifies the live source');
  // One file changed, so it is named rather than chosen from a list.
  assert.equal(await tab.evaluate(`document.querySelector('.history-source-name')?.textContent`), 'main.html', 'a single changed file is named');
  assert.equal(await tab.evaluate(`document.querySelector('[aria-label="History file"]')`), null, 'no file list for a single changed file');
  await expectDiff(sources[1], current);
  const addition = '<p>live update</p>';
  await tab.evaluate(`window.historyLive.append(${JSON.stringify(addition)})`);
  assert.equal(await tab.evaluate(`document.querySelector('.cm-merge-b .cm-content')?.textContent`), current, 'the comparison is a stable snapshot of the current source');
  await tab.evaluate(`document.querySelector('.history-workspace [aria-label="Reload the latest version"]').click()`);
  await expectDiff(sources[1], current + addition);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="Files"]').click()`);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  await tab.navigate(`${origin}/docs/paper?slowjoin=1`);
  // A reload lands on the files and the live source, never back in history.
  await until('reload opens the files and the current source', () => tab.evaluate(`!document.querySelector('.history-workspace') && document.getElementById('sidebar-panel-files')?.hidden === false && document.querySelector('.cm-content')?.textContent === ${JSON.stringify(current + addition)}`), 10000);
  // The authors tab keeps its rows when another panel is visited and returned to.
  const authorsRows = `!!document.querySelector('.hx-authors button.hx-author')`;
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  const authorsTab = `[...document.querySelectorAll('#sidebar-panel-history [role="tab"]')]
    .find((node) => node.getClientRects().length > 0 && node.textContent.trim() === 'Authors')`;
  await until('history tabs mounted after reload', () => tab.evaluate(`Boolean(${authorsTab})`), 10000);
  await tab.evaluate(`${authorsTab}.click()`);
  await until('the authors tab lists a row', () => tab.evaluate(authorsRows), 10000);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="Files"]').click()`);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-label="History"]').click()`);
  await until('the authors tab still lists its rows after returning to history', () => tab.evaluate(authorsRows), 10000);
  console.log('history reader: the authors tab keeps its content after visiting another panel');
  console.log('history reader: paged history and preview isolation passed');
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);

  const replaceToggle = `document.querySelector('button[aria-controls="search-replace-row"]')`;
  const replaceAll = `document.querySelector('#search-replace-row button')`;

  createdAt = "history-test-replace";
  await tab.navigate(`${origin}/docs/paper?search-replace-crlf`);
  const healed = crlfSource.replaceAll("\r\n", "\n");
  const replaced = healed.replaceAll("needle", "thread");
  await until("Reader heals the CRLF source", () => tab.evaluate(
    `window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(healed)}`), 10000);
  await tab.evaluate(`document.querySelector('.sidebar-activity [aria-controls="sidebar-panel-search"]').click()`);
  await until("Reader Search can show Replace", () => tab.evaluate(`Boolean(${replaceToggle})`), 3000);
  await tab.evaluate(`${replaceToggle}.click()`);
  await tab.evaluate(`(() => {
    for (const [selector, value] of [
      ['#sidebar-panel-search [aria-label="Search all files"]', 'needle'],
      ['#search-replace-row input', 'thread'],
    ]) {
      const input = document.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  await until("Reader Replace All has matches", () => tab.evaluate(`${replaceAll}?.disabled === false`), 3000);
  await tab.evaluate(`${replaceAll}.click()`);
  await until("Reader Replace All commits both replacements in LF source", () => tab.evaluate(
    `window.historyLive.source() === ${JSON.stringify(replaced)} &&
      window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(replaced)}`), 10000);
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);

  createdAt = "history-test-row";
  await tab.navigate(`${origin}/docs/paper?search-replace-row`);
  const healedRows = rowSource.replaceAll("\r\n", "\n");
  const replacedRow = healedRows.replace("needle and needle", "thread and thread");
  await until("Reader opens the main file", () => tab.evaluate(
    `window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(healedRows)}`), 10000);
  await tab.evaluate(`(() => {
    const view = window.readHistoryTestEditor();
    view.focus();
    view.dispatch({ selection: { anchor: 6 } });
    document.querySelector('.sidebar-activity [aria-controls="sidebar-panel-search"]').click();
  })()`);
  await until("Reader Search is ready", () => tab.evaluate(`Boolean(${replaceToggle})`), 3000);
  await tab.evaluate(`(() => {
    const input = document.querySelector('#sidebar-panel-search [aria-label="Search all files"]');
    input.value = 'needle';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const searchMatch = (file, line) => `Array.from(document.querySelectorAll('#sidebar-panel-search .search-group'))
    .find(group => group.querySelector('.search-name')?.textContent === ${JSON.stringify(file)})
    ?.querySelectorAll('.search-match')[${line}]`;
  const otherMatch = searchMatch("notes.html", 0);
  await until("Search finds a match in notes.html", () => tab.evaluate(`Boolean(${otherMatch})`), 3000);
  await tab.evaluate(`(${otherMatch}).click()`);
  await until("Reader selects the match in notes.html", () => tab.evaluate(`(() => {
    const state = window.readHistoryTestEditor()?.state;
    if (state?.doc.toString() !== ${JSON.stringify(otherSource)}) return false;
    const { from, to } = state.selection.main;
    return from === ${otherSource.indexOf("needle")} && state.sliceDoc(from, to) === 'needle';
  })()`), 3000);
  await tab.evaluate(`(() => {
    const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
    window.readHistoryTestEditor().contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
      key: mac ? '-' : 'ArrowLeft', ctrlKey: mac, altKey: !mac, bubbles: true, cancelable: true,
    }));
  })()`);
  await until("Back restores the original file and caret", () => tab.evaluate(`(() => {
    const state = window.readHistoryTestEditor()?.state;
    return state?.doc.toString() === ${JSON.stringify(healedRows)} &&
      state.selection.main.anchor === 6 && state.selection.main.empty;
  })()`), 3000);

  await tab.evaluate(`${replaceToggle}.click()`);
  await tab.evaluate(`(() => {
    const input = document.querySelector('#search-replace-row input');
    input.value = 'thread';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const replaceRow = `(${searchMatch("main.html", 0)})?.closest('.search-match-row')
    ?.querySelector('.search-row-replace button')`;
  await until("The first matching line can be replaced", () => tab.evaluate(`(${replaceRow})?.disabled === false`), 3000);
  await tab.evaluate(`(${replaceRow}).click()`);
  await until("Only the selected line's matches are replaced", () => tab.evaluate(
    `window.historyLive.source() === ${JSON.stringify(replacedRow)} &&
      window.readHistoryTestEditor()?.state.doc.toString() === ${JSON.stringify(replacedRow)}`), 10000);
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);

  // Simulate the editor refusing the first write. Replace All must leave
  // later files alone and release the button after the failure.
  await tab.navigate(`${origin}/docs/paper?search-replace-failure`);
  await until("search replacement controls", () => tab.evaluate(`Boolean(${replaceToggle})`), 3000);
  await tab.evaluate(`${replaceToggle}.click()`);
  await until("both files can be replaced", () => tab.evaluate(`${replaceAll}?.disabled === false`), 3000);
  await tab.evaluate(`${replaceAll}.click()`);
  await until("failed replacement released the button", () => tab.evaluate(`window.replaceAttempts.length > 0 && ${replaceAll}?.disabled === false`), 3000);
  assert.deepEqual(await tab.evaluate("window.replaceAttempts"), ["one"], "a failed replacement stops before the next file");
  assert.deepEqual(await tab.evaluate("window.replaceOffsets"), [5], "search uses the healed file text");
  assert.deepEqual(await tab.evaluate("window.replaceScope"), ["one", "two"], "an existing file that gains its first match stays out of scope");
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);

  await tab.navigate(`${origin}/docs/paper?search-replace-failure&peer-change`);
  await until("search replacement controls after navigation", () => tab.evaluate(`Boolean(${replaceToggle})`), 3000);
  await tab.evaluate(`${replaceToggle}.click()`);
  await until("initial matches are available", () => tab.evaluate(`${replaceAll}?.disabled === false`), 3000);
  await tab.evaluate(`${replaceAll}.click()`);
  await until("changed matched file refuses the batch", () => tab.evaluate("window.replaceOutcome === 'refused'"), 3000);
  assert.deepEqual(await tab.evaluate("window.replaceAttempts"), [], "a peer edit to a matched file prevents all writes");
  assert.deepEqual(await tab.evaluate("window.testErrors"), []);
} catch (error) {
  if (tab) console.error(await tab.evaluate(`JSON.stringify({errors:window.testErrors,selected:[...document.querySelectorAll('.timeline-here')].map(node=>node.textContent),source:[...document.querySelectorAll('.cm-content')].map(node=>node.textContent)})`));
  throw error;
} finally {
  await tab?.close(); http?.close(); removeTemporary(temp);
}
