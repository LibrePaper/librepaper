// The Changes panel, in a real browser.
//
// What is pinned here is what a reviewer can actually do: see the words a
// change takes out beside the ones it puts in, narrow the queue to one author,
// file, run or task, walk it from the keyboard, answer the change they are
// looking at, and answer for several at once. A reader without the right to
// review sees the rows and no verbs. At phone width the controls stay on one
// line each and line up with the rows beneath them.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { contentType, loroAlias } from "../helpers/loro.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-changes-"));
const entry = join(temporary, "entry.js");
writeFileSync(entry, `
import ${JSON.stringify(join(root, "src/styles/app.css"))};
import { mount, unmount, tick } from ${JSON.stringify(join(root, "node_modules/svelte/src/index-client.js"))};
import Changes from ${JSON.stringify(join(root, "src/components/reader/Changes.svelte"))};

window.accepted = [];
window.rejected = [];
window.rejectManyCalls = [];
window.revealed = [];
window.tracked = [];

// Three changes over two files. The first two are one agent run. Each change
// starts on the line given in its row.
const rows = [
  { id: 'c1', file_id: 'f1', path: 'paper.md', author: 'Ada', who: 'agent:ada', run: 'run-aaaa1111', line: 2,
    at: 3, position: 4, before: 'cat', after: 'tabby' },
  { id: 'c2', file_id: 'f2', path: 'notes.md', author: 'Ada', who: 'agent:ada', run: 'run-aaaa1111', line: 1,
    at: 2, position: 0, before: '', after: 'A new line.\\n' },
  { id: 'c3', file_id: 'f1', path: 'paper.md', author: 'Grace', who: 'acct-grace', run: '', line: 5,
    at: 1, position: 40, before: 'old', after: '' },
];
const files = [{ id: 'f1', path: 'paper.md' }, { id: 'f2', path: 'notes.md' }];

let staleIds = new Set();
const handlers = {
  onaccept: (row) => {
    if (staleIds.has(row.id)) return false;
    window.accepted.push(row.id);
    return true;
  },
  onreject: (row) => {
    if (staleIds.has(row.id)) return false;
    window.rejected.push(row.id);
    return true;
  },
  onrejectmany: (rows) => {
    window.rejectManyCalls.push(rows.map((row) => row.id));
    return rows.filter(handlers.onreject).length;
  },
  onreveal: (row) => window.revealed.push(row.id),
  ontracking: (on) => window.tracked.push(on),
};

let component = null;
window.show = async ({ stale = [], ...props } = {}) => {
  if (component) await unmount(component);
  staleIds = new Set(stale);
  window.accepted = []; window.rejected = []; window.rejectManyCalls = []; window.revealed = []; window.tracked = [];
  component = mount(Changes, { target: document.body, props: {
    changes: rows, files, canReview: true, canTrack: true, identity: 'Grace', ...handlers, ...props,
  } });
  await tick();
};
window.rowsData = rows;

window.rows = () => [...document.querySelectorAll('.change-row')].map((row) => ({
  id: row.querySelector('.row-main')?.id?.replace('change-', '') || '',
  kind: row.querySelector('.row-kind')?.textContent?.trim() || '',
  author: row.querySelector('.row-author')?.textContent?.trim() || '',
  location: row.querySelector('.row-location')?.textContent?.trim() || '',
  removed: row.querySelector('.deletion .change-text')?.textContent?.trim() || '',
  added: row.querySelector('.insertion .change-text')?.textContent?.trim() || '',
  meta: row.querySelector('.row-meta')?.textContent?.trim() || '',
  active: row.getAttribute('aria-current') === 'true',
  picked: !!row.querySelector('.row-pick')?.checked,
}));
window.count = () => document.querySelector('.changes-toolbar .changes-count')?.textContent?.trim() || '';
window.scope = () => document.querySelector('.changes-toolbar .scope-label')?.textContent?.trim() || '';
window.feedback = () => document.querySelector('.panel-status')?.textContent || '';
const press = (node) => {
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    node.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, button: 0, isPrimary: true, pointerType: 'mouse' }));
  }
};
const settle = async () => { await tick(); await new Promise((resolve) => setTimeout(resolve, 60)); await tick(); };
const mainOf = (id) => {
  const node = [...document.querySelectorAll('.row-main')].find((one) => one.id === 'change-' + id);
  if (!node) throw new Error('no row ' + id);
  return node;
};
// Clicking a row reveals the change it holds. Every row carries its own pair
// of answers, so acting on a row does not need it looked at first.
window.look = async (id) => { mainOf(id).click(); await settle(); };
window.act = async (id, action) => {
  mainOf(id).closest('.change-row').querySelector('.row-action.' + action).click();
};
window.actionCount = () => document.querySelectorAll('.row-action').length;
window.key = (key) => {
  document.querySelector('.changes-panel')
    .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
};
// Only the menu actually on show counts. Closed menus keep their items in the
// page, so the open one is the only list that is read.
const openItems = () => [...document.querySelectorAll('[data-part="content"][data-state="open"] [data-part="item"]')];
// The toolbar's Select all ticks every answerable row in view.
window.selectAll = async () => {
  const button = document.querySelector('.changes-toolbar .select-start');
  if (!button) throw new Error('select all is unavailable');
  button.click();
  await settle();
};
window.canSelect = () => !!document.querySelector('.changes-toolbar .select-start');
window.filterItems = async () => {
  const trigger = document.querySelector('.scope-trigger');
  if (!trigger) return null;
  press(trigger);
  await settle();
  const labels = openItems().map((node) => node.textContent.trim().replace('\\u2713', ''));
  press(trigger);
  await settle();
  return labels;
};
window.filter = async (label) => {
  const trigger = document.querySelector('.scope-trigger');
  if (!trigger) throw new Error('change scope is unavailable');
  press(trigger);
  await settle();
  const item = openItems().find((node) => node.textContent.trim().endsWith(label));
  if (!item) throw new Error('no scope ' + label);
  press(item);
  await settle();
};
// A Shift-click on the row's main part ticks it, which is how a desktop reader
// starts a selection while the boxes are hidden.
window.shiftClick = (id) => {
  mainOf(id).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, shiftKey: true }));
};
// The checkboxes a reader can see. On a desktop that is none until a selection
// starts.
window.visiblePicks = () => [...document.querySelectorAll('.row-pick')].filter((node) => node.getClientRects().length > 0).length;
window.barButton = (word) => [...document.querySelectorAll('.select-bar button')]
  .find((node) => node.textContent.trim().startsWith(word)) || null;
window.confirmButton = () => document.querySelector('.confirm-bar .bar-action.confirm');
window.confirmText = () => document.querySelector('.confirm-bar .confirm-text')?.textContent?.trim() || '';
window.selectedCount = () => document.querySelector('.select-bar .select-count')?.textContent?.trim() || '';
window.picks = () => document.querySelectorAll('.row-pick').length;
window.empty = () => document.querySelector('.changes-empty-title')?.textContent?.trim() || '';
window.emptyNote = () => document.querySelector('.changes-empty-note')?.textContent?.trim() || '';
window.ready = true;
await window.show();
`);

let server, page;
try {
  await build({
    configFile: false, root, plugins: [svelte(), tailwindcss()], logLevel: "error",
    resolve: { alias: loroAlias },
    build: { outDir: join(temporary, "build"), lib: { entry, formats: ["es"], fileName: () => "panel.js" } },
  });
  server = createServer((request, response) => {
    const file = request.url === "/panel.js" ? "panel.js" : request.url === "/style.css" ? "librepaper-web.css" : null;
    response.setHeader("content-type", file ? contentType(file) : "text/html");
    response.end(file
      ? readFileSync(join(temporary, "build", file))
      : '<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/style.css"><style>body{display:flex;height:700px;width:380px;overflow:hidden}</style></head><body><script type="module" src="/panel.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  page = await browser("chromium", join(temporary, "profile"), 26000 + Math.floor(Math.random() * 10000));
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("panel", () => page.evaluate("window.ready"), 15000);

  const ev = (code) => page.evaluate(code);
  const waitFor = (label, code) => until(label, async () => Boolean(await ev(code)), 4000);

  // One row per change, in the order the paper is read: file order, then
  // offset within the file. The words on both sides of a change stay readable,
  // each under its own kind, author and place.
  const rows = await ev("window.rows()");
  assert.deepEqual(rows.map((row) => row.id), ["c1", "c3", "c2"], "rows follow the reading order of the paper");
  assert.equal(rows[0].removed, "cat", "the words a change takes out stay readable");
  assert.equal(rows[0].added, "tabby", "beside the ones it puts in");
  assert.equal(rows[0].kind, "Replacement", "a change that does both is a replacement");
  assert.equal(rows.find((row) => row.id === "c2").kind, "Addition", "an insertion is an addition");
  assert.equal(rows.find((row) => row.id === "c3").kind, "Deletion", "a removal is a deletion");
  assert.equal(rows.find((row) => row.id === "c2").removed, "", "a pure insertion shows nothing struck through");
  assert.equal(rows.find((row) => row.id === "c3").added, "", "a pure deletion shows nothing inserted");
  assert.equal(await ev("window.count()"), "3 pending");
  assert.equal(rows[0].author, "Ada", "the author is named under the change");
  assert.equal(rows.find((row) => row.id === "c3").author, "You", "the reader's own change is marked");
  assert.match(rows[0].meta, /Run run-aaaa/, "a change that belongs to a run says so");
  assert.equal(rows[0].location, "paper.md:2", "with two files under review the location names the file and line");

  // With one file under review the location names only the line.
  await ev("window.show({ changes: window.rowsData.filter((row) => row.file_id === 'f1'), files: [{ id: 'f1', path: 'paper.md' }] })");
  assert.equal((await ev("window.rows()")).find((row) => row.id === "c1").location, "Line 2", "one file, so the line alone");
  await ev("window.show()");

  // Clicking a row reveals it, and every row offers its pair of answers.
  assert.equal(await ev("window.actionCount()"), 6, "three rows, and each carries a pair of buttons");
  await ev('window.look("c3")');
  assert.deepEqual(await ev("window.revealed.slice(-1)"), ["c3"], "clicking a row reveals it");

  // The scope menu holds one choice at a time. Run is offered because some row
  // has one.
  assert.equal(await ev("window.scope()"), "All changes", "with nothing narrowed the scope is all changes");
  assert.deepEqual(await ev("window.filterItems()"),
    ["All changes", "Ada", "Grace (you)", "paper.md", "notes.md", "Run run-aaaa"],
    "author, file and run are scopes, and one is chosen at a time");
  await ev('window.filter("notes.md")');
  await waitFor("file scoped", "window.rows().length === 1");
  assert.deepEqual((await ev("window.rows()")).map((row) => row.id), ["c2"]);
  assert.equal(await ev("window.count()"), "1 pending");
  assert.equal(await ev("window.scope()"), "notes.md");
  await ev('window.filter("All changes")');
  await waitFor("scope restored", "window.rows().length === 3");
  assert.equal(await ev("window.count()"), "3 pending", "with all changes in scope the count is the plain total");
  assert.equal(await ev("window.scope()"), "All changes");

  await ev('window.filter("Grace (you)")');
  await waitFor("author scoped", "window.rows().length === 1");
  assert.deepEqual((await ev("window.rows()")).map((row) => row.id), ["c3"]);
  // Choosing a run replaces the author scope, because scopes are exclusive.
  await ev('window.filter("Run run-aaaa")');
  await waitFor("run scoped", "window.rows().length === 2");
  assert.deepEqual((await ev("window.rows()")).map((row) => row.id), ["c1", "c2"], "the run scope keeps the pass together");
  await ev('window.filter("All changes")');
  await waitFor("scope cleared", "window.rows().length === 3");

  // Directory paths update independently of the rows. In a collision the
  // two raw paths are identical, but the displayed filter still picks one ID.
  await ev(`window.show({
    changes: window.rowsData.map((row) => ({ ...row, path: "one.md" })),
    files: [{ id: "f1", path: "one.md" }, { id: "f2", path: "one (2).md" }],
  })`);
  await ev('window.filter("one (2).md")');
  await waitFor("collision path scoped", "window.rows().length === 1");
  assert.deepEqual((await ev("window.rows()")).map((row) => [row.id, row.location]), [["c2", "one (2).md:1"]]);
  await ev('window.filter("one.md")');
  await waitFor("other collision path scoped", "window.rows().length === 2");
  assert.deepEqual((await ev("window.rows()")).map((row) => row.id), ["c1", "c3"]);
  await ev('window.filter("All changes")');
  await waitFor("collision scope cleared", "window.rows().length === 3");
  await ev("window.show()");

  // Without any run there is no run scope.
  await ev("window.show({ changes: window.rowsData.map((row) => ({ ...row, run: '' })) })");
  assert.deepEqual(await ev("window.filterItems()"), ["All changes", "Ada", "Grace (you)", "paper.md", "notes.md"],
    "no run, no run scope");
  // The ids handed in by the reader open the panel narrowed to exactly those
  // rows, even when they belong to different runs. The scope menu widens it
  // again.
  await ev("window.show({ ids: ['c2', 'c3'] })");
  await waitFor("opened on ids", "window.rows().length === 2");
  assert.deepEqual((await ev("window.rows()")).map((row) => row.id).sort(), ["c2", "c3"], "a task scope shows exactly those rows");
  assert.equal(await ev("window.scope()"), "This task", "the task scope is named");
  assert.equal(await ev("window.count()"), "2 pending");
  assert.equal(await ev("!!document.querySelector('.ids-bar')"), false, "there is no ids bar");
  assert.equal(await ev("!!document.querySelector('.show-all')"), false, "and no show all button");
  await ev('window.filter("All changes")');
  await waitFor("task scope cleared", "window.rows().length === 3");

  // A scope that hides every change says so. The scope menu is the way back.
  await ev("window.show({ ids: ['zz'] })");
  await waitFor("nothing in this task", "document.querySelector('.changes-empty-title')?.textContent?.includes('No pending changes in this task')");
  assert.equal(await ev("document.querySelectorAll('.change-row').length"), 0, "no rows are shown");
  assert.equal(await ev("window.empty()"), "No pending changes in this task");
  assert.equal(await ev("window.emptyNote()"), "3 pending in all changes.");
  assert.equal(await ev("!!document.querySelector('.clear-filters')"), false, "there is no clear button");
  assert.equal(await ev("!!document.querySelector('.scope-trigger')"), true, "the scope menu is still there");
  await ev('window.filter("All changes")');
  await waitFor("filters restored", "window.rows().length === 3");
  await ev("window.show()");

  // Answering a change calls back with the row, and the queue moves on to the
  // next change in the paper, whether or not the document has dropped the row.
  await ev('window.act("c1", "accept")');
  await waitFor("accepted", "window.accepted.length > 0");
  assert.deepEqual(await ev("window.accepted"), ["c1"]);
  await waitFor("advanced", 'window.rows().some((row) => row.id === "c3" && row.active)');

  // A row can still be visible when its record is already gone.
  await ev('window.show({ stale: ["c1"] })');
  await ev('window.act("c1", "accept")');
  await waitFor("stale acceptance shown", 'window.feedback().includes("Could not accept this change.")');
  assert.deepEqual(await ev("window.accepted"), []);
  assert.deepEqual(await ev("window.revealed"), []);
  assert.equal(await ev('window.rows().find((row) => row.id === "c1").active'), true);

  // The keyboard walks the same queue.
  await ev("window.show()");
  await ev('window.key("j")');
  await waitFor("moved down", 'window.rows().some((row) => row.id === "c3" && row.active)');
  await ev('window.key("a")');
  await waitFor("accepted by key", "window.accepted.length === 1");
  assert.deepEqual(await ev("window.accepted"), ["c3"]);
  // Answering moves on to the next change in the paper.
  await waitFor("advanced after the key", 'window.rows().some((row) => row.id === "c2" && row.active)');
  await ev('window.key("k")');
  await waitFor("moved up", 'window.rows().some((row) => row.id === "c3" && row.active)');
  await ev('window.key("r")');
  await waitFor("rejected by key", "window.rejected.length === 1");
  assert.deepEqual(await ev("window.rejected"), ["c3"]);
  await waitFor("advanced after reject", 'window.rows().some((row) => row.id === "c2" && row.active)');
  await ev('window.key("ArrowUp")');
  await waitFor("arrow up", 'window.rows().some((row) => row.id === "c3" && row.active)');
  await ev('window.key("ArrowDown")');
  await waitFor("arrow down", 'window.rows().some((row) => row.id === "c2" && row.active)');

  // The tracking switch is labelled as the verb it is, and reports what was
  // asked of it.
  await ev("window.show()");
  const toggle = await ev("document.querySelector('.tracking-toggle')?.textContent || ''");
  assert.match(toggle, /Track/);
  assert.doesNotMatch(toggle, /Track changes/, "the switch says Track and nothing longer");
  await ev("document.querySelector('.tracking-toggle').click()");
  await waitFor("tracking asked", "window.tracked.length > 0");

  // Every answerable row carries a checkbox in the page, so ticking needs no
  // mode to enter. On a desktop the boxes stay hidden until a selection starts:
  // a Shift-click ticks a row and shows them all, and the x key ticks the
  // active row the same way. The selection bar of verbs appears once a box is
  // ticked.
  await ev("window.show()");
  assert.equal(await ev("window.canSelect()"), true, "with changes pending the select all control is offered");
  assert.equal(await ev("window.picks()"), 3, "every answerable row has a checkbox in the page");
  assert.equal(await ev("window.visiblePicks()"), 0, "but on a desktop no box shows before a selection starts");
  assert.equal(await ev("!!document.querySelector('.select-bar')"), false, "no selection bar while nothing is ticked");
  assert.equal(await ev("!!document.querySelector('.scope-trigger')"), true, "and the scope menu is still offered");
  await ev('window.shiftClick("c1")');
  await waitFor("one ticked by shift", 'window.selectedCount() === "1 selected"');
  assert.equal(await ev("window.visiblePicks()"), 3, "a selection shows every box");
  assert.deepEqual((await ev("window.rows()")).filter((row) => row.picked).map((row) => row.id), ["c1"], "the shift-clicked row is ticked");
  // The x key toggles the active row, which is the first row here.
  await ev('window.key("x")');
  await waitFor("x unticks the active row", "window.rows().filter((row) => row.picked).length === 0");
  assert.equal(await ev("window.visiblePicks()"), 0, "with nothing ticked the boxes hide again");
  await ev('window.key("x")');
  await waitFor("x ticks the active row", 'window.selectedCount() === "1 selected"');
  await ev('window.shiftClick("c2")');
  await waitFor("two ticked", 'window.selectedCount() === "2 selected"');
  assert.equal(await ev("!!document.querySelector('.select-start')"), false, "the select all control gives way to the selection bar");
  assert.equal(await ev("!!document.querySelector('.scope-trigger')"), false, "and the scope is not offered while ticking");
  assert.deepEqual((await ev("window.rows()")).filter((row) => row.picked).map((row) => row.id).sort(), ["c1", "c2"], "the ticked rows are marked");
  assert.equal(await ev("window.actionCount()"), 6, "ticked rows keep their own Accept and Reject buttons");
  await ev("window.barButton('Reject').click()");
  assert.match(await ev("window.confirmText()"), /Reject 2 selected changes\?/, "two ticks are confirmed before they are answered");
  assert.equal(await ev("window.rejected.length"), 0, "nothing is rejected until the confirmation is given");
  await ev("window.confirmButton().click()");
  await waitFor("bulk rejected", "window.rejected.length === 2");
  assert.deepEqual((await ev("window.rejected")).sort(), ["c1", "c2"]);
  assert.deepEqual((await ev("window.rejectManyCalls")).map((ids) => [...ids].sort()), [["c1", "c2"]], "one call carries both ids");
  assert.match(await ev("window.feedback()"), /2 changes rejected/);
  assert.equal(await ev("!!document.querySelector('.select-bar')"), false, "the ticks are spent and the bar closes behind them");
  assert.equal(await ev("window.rows().filter((row) => row.picked).length"), 0, "and no box stays ticked");

  // A single ticked row is answered at once, with no confirmation in the way.
  await ev("window.show()");
  await ev('window.shiftClick("c3")');
  await waitFor("one ticked", 'window.selectedCount() === "1 selected"');
  await ev("window.barButton('Accept').click()");
  await waitFor("single accepted", "window.accepted.length === 1");
  assert.deepEqual(await ev("window.accepted"), ["c3"]);
  assert.equal(await ev("!!document.querySelector('.confirm-bar')"), false, "one tick needs no confirmation");

  // Select all ticks only the rows the scope leaves in view. With one file in
  // scope the verb is plain Accept, because it cannot reach the whole project.
  await ev("window.show()");
  await ev('window.filter("paper.md")');
  await ev("window.selectAll()");
  await waitFor("selected all in view", 'window.selectedCount() === "2 selected"');
  assert.equal(await ev("window.barButton('Select all').disabled"), true, "and offers nothing more to tick");
  assert.equal(await ev("window.barButton('Accept').textContent.trim()"), "Accept", "one file in scope, so the verb is Accept and not Accept all");

  // Accept all and Reject all come from ticking every change in the project.
  // Each asks once more before it answers anything.
  await ev("window.show()");
  await ev("window.selectAll()");
  await waitFor("all three ticked",'window.selectedCount() === "3 selected"');
  assert.equal(await ev("window.barButton('Accept').textContent.trim()"), "Accept all", "with every change ticked the verb names the project");
  await ev("window.barButton('Accept').click()");
  await waitFor("asked to confirm", "/Accept all 3 pending changes in this project\\?/.test(document.querySelector('.confirm-bar .confirm-text')?.textContent || '')");
  assert.match(await ev("window.confirmText()"), /Accept all 3 pending changes in this project\?/, "the whole project is named");
  assert.deepEqual(await ev("window.accepted"), [], "nothing is answered before the confirmation");
  await ev("window.confirmButton().click()");
  await waitFor("all accepted", "window.accepted.length === 3");
  assert.match(await ev("window.feedback()"), /3 changes accepted/);

  await ev("window.show()");
  await ev("window.selectAll()");
  await waitFor("all ticked for reject",'window.selectedCount() === "3 selected"');
  assert.equal(await ev("window.barButton('Reject').textContent.trim()"), "Reject all", "with every change ticked the reject verb names the project");
  await ev("window.barButton('Reject all').click()");
  await waitFor("reject asked", "!!document.querySelector('.confirm-bar')");
  await ev("window.confirmButton().click()");
  await waitFor("all rejected", "window.rejected.length === 3");
  assert.deepEqual((await ev("window.rejectManyCalls")).map((ids) => [...ids].sort()), [["c1", "c2", "c3"]], "reject all is one call with every id");

  // The confirmation can outlive a row's record. Each bulk action reports
  // the number of changes actually made and counts the stale row as failed.
  for (const [action, result] of [["Accept", "accepted"], ["Reject", "rejected"]]) {
    await ev('window.show({ stale: ["c2"] })');
    await ev('window.shiftClick("c1")');
    await ev('window.shiftClick("c2")');
    await waitFor("two selected for partial decision", 'window.selectedCount() === "2 selected"');
    await ev("window.barButton(" + JSON.stringify(action) + ").click()");
    await ev("window.confirmButton().click()");
    await waitFor("partial decision feedback", "window.feedback().includes(" + JSON.stringify("1 " + result + "; 1 failed.") + ")");
    assert.deepEqual(await ev("window." + result), ["c1"]);
  }

  // Escape closes the confirmation without answering anything, and a second
  // Escape clears the ticks, which takes the selection bar with them.
  await ev("window.show()");
  await ev("window.selectAll()");
  await waitFor("all ticked for escape", 'window.selectedCount() === "3 selected"');
  await ev("window.barButton('Reject all').click()");
  await waitFor("confirmation open", "!!document.querySelector('.confirm-bar')");
  await ev('window.key("Escape")');
  await waitFor("confirmation closed", "!document.querySelector('.confirm-bar')");
  assert.deepEqual(await ev("window.rejected"), []);
  assert.equal(await ev("!!document.querySelector('.select-bar')"), true, "the first Escape leaves the selection in place");
  await ev('window.key("Escape")');
  await waitFor("selection cleared", "!document.querySelector('.select-bar')");
  assert.equal(await ev("window.rows().filter((row) => row.picked).length"), 0, "the second Escape unticks every row");
  assert.equal(await ev("window.picks()"), 3, "and the checkboxes stay for the next pass");
  assert.deepEqual(await ev("window.rejected"), [], "and still nothing is rejected");

  // A refused decision is reported and leaves the row where it was.
  await ev("window.show({ onreject: () => { throw new Error('The document is read-only.'); } })");
  await ev('window.act("c1", "reject")');
  await waitFor("refusal shown", "/read-only/.test(window.feedback())");
  assert.equal(await ev("window.rows().length"), 3);

  // A long change is clamped, and its button opens the whole of it again.
  await ev("window.show({ changes: [{ ...window.rowsData[0], after: 'x\\n'.repeat(10) }] })");
  assert.equal(await ev("!!document.querySelector('.row-diff.clamped')"), true, "a change over six lines is clamped");
  assert.equal(await ev("document.querySelector('.row-more')?.textContent?.trim()"), "Show more");
  await ev("document.querySelector('.row-more').click()");
  await waitFor("expanded", "document.querySelector('.row-more')?.textContent?.trim() === 'Show less'");
  assert.equal(await ev("!!document.querySelector('.row-diff.clamped')"), false, "and the whole change is shown");

  // Without the right to review the queue is readable and inert: no verbs, no
  // checkboxes, no select control.
  await ev("window.show({ canReview: false })");
  assert.equal((await ev("window.rows()")).length, 3, "a reader still sees every change");
  assert.equal(await ev("window.actionCount()"), 0, "and is offered no button to answer one");
  assert.equal(await ev("window.canSelect()"), false, "and no select control");
  await ev('window.key("a")');
  await ev('window.key("r")');
  assert.deepEqual(await ev("[window.accepted, window.rejected]"), [[], []], "the keys answer nothing for a reader");
  assert.equal(await ev("window.picks()"), 0, "and no checkboxes appear");

  // Nothing left to answer: a sentence, and no toolbar standing over nothing.
  await ev("window.show({ changes: [] })");
  assert.equal(await ev("window.empty()"), "No pending changes");
  assert.equal(await ev("window.emptyNote()"), "Changes to review will appear here.");
  assert.equal(await ev("window.actionCount()"), 0);
  assert.equal((await ev("window.rows()")).length, 0, "and no rows remain");
  assert.equal(await ev("!!document.querySelector('.changes-toolbar')"), false, "and no toolbar is shown");
  assert.equal(await ev("window.canSelect()"), false, "and nothing can be selected");

  // At phone width the panel does not scroll sideways, each header control
  // stays on one line, and the left and right edges line up with the rows.
  await ev("document.body.style.width = '240px'");
  await ev("window.show({ ids: ['c2', 'c3'] })");
  await waitFor("narrow rows", "window.rows().length === 2");
  await ev("new Promise((resolve) => setTimeout(resolve, 60))");
  const narrow = await ev(`(() => {
    const panel = document.querySelector('.changes-panel');
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    return {
      scrollWidth: panel.scrollWidth,
      clientWidth: panel.clientWidth,
      titleHeight: box('.changes-panel .panel-tabs-row').height,
      toolbarHeight: box('.changes-toolbar').height,
      scopeLeft: box('.scope-label').left,
      rowLeft: box('.change-row > :first-child').left,
      trackingInTabRow: !!document.querySelector('.panel-tabs-row .tracking-toggle'),
    };
  })()`);
  await ev("document.body.style.width = ''");
  assert.ok(narrow.scrollWidth <= narrow.clientWidth, `the panel does not scroll sideways (${narrow.scrollWidth} against ${narrow.clientWidth})`);
  assert.ok(narrow.titleHeight < 48, `the tab row, with the tracking switch in it, is one line (${narrow.titleHeight}px)`);
  assert.equal(narrow.trackingInTabRow, true, "the tracking switch sits in the tab row");
  assert.ok(narrow.toolbarHeight < 48, `the toolbar is one line (${narrow.toolbarHeight}px)`);
  assert.ok(Math.abs(narrow.scopeLeft - narrow.rowLeft) <= 1, "the scope name and the rows share a left edge");

  console.log("changes-browser: rows with kinds, authors and locations, the scope menu, task and empty scopes, keyboard, selection with Accept all and Reject all, Escape, long changes, read-only readers, the empty queue and the phone-width layout passed");
} finally {
  await page?.close();
  server?.close();
  removeTemporary(temporary);
}
