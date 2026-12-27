// Browser regression checks for the Skeleton file explorer and real shared operations.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { zip } from "../../src/lib/zip.js";
import { connectChromiumPage } from "../helpers/chromium-page.mjs";
import { pause, spawnChromium, stopBrowserProcess, removeTemporary } from "../helpers/browser-driver.mjs";

// The paper somebody arrives with. Dropped on the explorer it is the files
// inside it: the wrapper folder gone, Quarto's rendered output left behind.
const archive = Buffer.from(await zip({
  "paper/report.qmd": "# Report",
  "paper/report.html": "<p>generated</p>",
  "paper/chapters/one.qmd": "# One",
  "paper/fig/plot.png": new Uint8Array([137, 80, 78, 71]),
  "paper/_freeze/cache.json": "{}",
}).arrayBuffer()).toString("base64");

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-files-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "chrome");
const entry = join(temporary, "entry.js");
const port = 19000 + Math.floor(Math.random() * 1000);

const source = `
import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
import { tick, createRawSnippet } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
import Files from ${JSON.stringify(join(root, "web/src/components/reader/Files.svelte"))};
import Collaboration from ${JSON.stringify(join(root, "web/src/components/reader/Collaboration.svelte"))};
import Diagnostics from ${JSON.stringify(join(root, "web/src/components/reader/Diagnostics.svelte"))};
import Share from ${JSON.stringify(join(root, "web/src/components/reader/Share.svelte"))};
import Agent from ${JSON.stringify(join(root, "web/src/components/reader/Agent.svelte"))};
import Nav from ${JSON.stringify(join(root, "web/src/components/Nav.svelte"))};
import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};
import { sha256Hex } from ${JSON.stringify(join(root, "web/src/lib/digest.js"))};
import { createWorkspace } from ${JSON.stringify(join(root, "web/src/lib/reader/workspace.svelte.js"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};
const session = joinSession({ send() {}, mayEdit: true });
const rules = { extensions: [".tex", ".md", ".qmd"], text_extensions: [".tex", ".md", ".qmd"], asset_extensions: [".png"],
  derived_extensions: [], max_path: 200, max_files: 200, log_quota_bytes: 1000000, storage: { per_owner: 1000000 } };
const workspace = createWorkspace({ slug: "browser-test", canEdit: () => true,
  upload: async (_slug, file) => ({ sha: await sha256Hex(await file.arrayBuffer()) }) });
workspace.attach(session); workspace.setRules(rules);
const main = session.addText("main.tex", "main");
const child = session.addText("chapters/one.tex", "chapter");
session.addFolder("empty", rules);
const component = createClassComponent({ component: Files, target: document.body, props: {
  files: session.list(), folders: session.folders(), rules, mayEdit: true, open: main, preview: "main.tex", locked: "",
  onadd: (path) => session.addText(path), onmkdir: (path) => session.addFolder(path, rules),
  onrelocate: (...args) => session.relocate(args[0], args[1], rules, args[2]),
  ondelete: (entries) => session.removeEntries(entries),
  onduplicate: (entry, path) => session.duplicateEntry(entry, path, rules),
  onopen: (file) => component.$set({ open: file.id }),
  ontext: workspace.addDroppedText,
  onfigure: workspace.addFigure,
  previewable: (path) => /\.(tex|md|qmd)$/.test(path),
  onlock: (file) => { window.locked = file.path; component.$set({ locked: file.path, preview: file.path }); },
  onunlock: () => { window.locked = ''; component.$set({ locked: '', preview: 'main.tex' }); },
} });
session.onFiles(() => component.$set({ files: session.list(), folders: session.folders() }));
const flush = async () => { await tick(); await new Promise((resolve) => setTimeout(resolve, 80)); await tick(); };
const button = (label) => document.querySelector('[aria-label="' + label + '"]');
const row = (path) => document.querySelector('.explorer-row[data-tip="' + path + '"]');
const check = (condition, message) => { if (!condition) throw new Error(message); };
const key = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const name = async (label, value) => { const input = button(label); check(input, 'missing input ' + label + ' inputs: ' + [...document.querySelectorAll('input')].map(x=>x.outerHTML).join(' ') + ' menus: ' + [...document.querySelectorAll('[role=menu][data-state=open]')].map(x=>x.outerHTML).join(' ')); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); key(input, 'Enter'); await flush(); };
const menu = async (path, text) => {
  const target = row(path), bounds = target.getBoundingClientRect();
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: bounds.left + 40, clientY: bounds.top + 8 })); await flush();
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim().startsWith(text) && item.getClientRects().length);
  check(item, 'missing menu item ' + text); item.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true })); await flush(); item.click(); await flush();
};
window.contextCheck = async (lower = false) => {
  document.body.style.paddingTop = lower ? "190px" : "64px";
  await flush();
  const target = row('main.tex');
  const rect = target.getBoundingClientRect();
  const x = rect.left + 90, y = rect.top + rect.height / 2;
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y }));
  await flush();
  const menu = document.querySelector('[role="menu"][data-state="open"]');
  check(menu, 'right click opens the file menu');
  const bounds = menu.getBoundingClientRect();
  check(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight, 'context menu remains inside viewport');
  check(Math.min(Math.abs(bounds.top - y), Math.abs(bounds.bottom - y)) < 20, 'context menu stays next to right click');
  check(Math.abs(bounds.left - x) < 20, 'context menu has pointer horizontal position');
  check(getComputedStyle(menu).fontFamily === getComputedStyle(target).fontFamily, 'consistent menu font');
  check(getComputedStyle(menu).fontSize === getComputedStyle(target).fontSize, 'consistent menu font size');
  const item = menu.querySelector('[role="menuitem"]');
  const itemRect = item.getBoundingClientRect();
  check(menu.contains(document.elementFromPoint(itemRect.left + 8, itemRect.top + 8)), 'context menu is above page content');
  return true;
};
window.filesCheck = async () => {
  await flush();
  check(document.querySelector('[role="tree"]'), 'Skeleton tree mounted');
  check(!document.querySelector('.explorer-root'), 'no redundant root row');
  check(!document.querySelector('.explorer-more'), 'no collapsed action menus');
  check(!document.querySelector('.explorer .panel-title'), 'no visible panel title');
  for (const label of ['New file', 'New folder', 'Upload files', 'Collapse all folders', 'Download project']) {
    const control = button(label);
    check(control && control.getClientRects().length, label + ' is visible');
    check(document.querySelector('.panel-actions').contains(control), label + ' remains in the toolbar');
    check(control.querySelector('svg path, svg rect'), label + ' has an actual icon');
  }
  check(!button('Rename selected item') && !button('Move selected items'), 'no redundant selection toolbar');
  check(!document.querySelector('[aria-label="Main file"]'), 'no favorite-looking star');
  row('main.tex').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await flush();
  await name('Rename main.tex', 'renamed-main.tex');
  check(session.paths.get(main) === 'renamed-main.tex', 'double click renames a file');
  row('renamed-main.tex').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await flush();
  await name('Rename renamed-main.tex', 'main.tex');
  check(row('main.tex').getBoundingClientRect().height <= 40, 'compact file rows');
  check(document.querySelector('.explorer-row svg').getBoundingClientRect().width <= 24, 'compact icons');
  // Nothing is locked, so no eye is solid. The file the preview is rendering
  // offers the same faint lock as any other, at the far end of its row.
  const eye = row('main.tex').querySelector('button[aria-label="Lock preview on main.tex"]');
  check(eye && !eye.classList.contains('shown'), 'the previewed file offers the faint lock eye');
  check(document.querySelectorAll('.explorer-preview.shown').length === 0, 'no eye is solid without a lock');
  check(row('main.tex').getBoundingClientRect().right - eye.getBoundingClientRect().right < 16, 'the eye sits at the right edge of its row');
  // The chevron and the guide are the tree machine's own parts, so what they
  // say is what it thinks: a second copy of the expansion kept in this
  // component could disagree with the folder it is drawn on.
  const chevron = (path) => row(path).querySelector('[data-part="branch-indicator"]');
  check(!row('main.tex').querySelector('[data-part="branch-indicator"]'),
    'a file has no chevron, only the space one would take');
  check(chevron('chapters')?.dataset.state === 'closed', 'a shut folder points its chevron aside');
  row('chapters').click(); await flush();
  check(chevron('chapters')?.dataset.state === 'open', 'an open folder turns it down');
  // Any other file that renders alone carries a faint eye that locks the
  // preview there, without opening the file.
  const lockOne = row('chapters/one.tex').querySelector('button[aria-label="Lock preview on one.tex"]');
  check(lockOne, 'a file that renders alone offers its eye as a button');
  lockOne.click(); await flush();
  check(window.locked === 'chapters/one.tex', 'the eye locks the preview on its file');
  check(document.querySelector('.explorer-open')?.getAttribute('data-tip') !== 'chapters/one.tex', 'the eye does not open the file');
  const unlockOne = row('chapters/one.tex').querySelector('button[aria-label="Unlock the preview"]');
  check(unlockOne, 'the locked row shows the solid eye as a button that unlocks');
  check(!row('chapters/one.tex').querySelector('[aria-label="Lock preview on one.tex"]'), 'a locked row does not also offer the lock');
  check(row('main.tex').querySelector('button[aria-label="Lock preview on main.tex"]'), 'the old file offers its eye again');
  check(document.querySelectorAll('[aria-label="Unlock the preview"]').length === 1, 'only the locked file carries the unlock eye');
  unlockOne.click(); await flush();
  check(window.locked === '', 'pressing the solid eye unlocks');
  check(row('main.tex').hasAttribute('data-previewed') && !document.querySelector('.explorer-preview.shown'), 'the preview is back on the followed file, and no eye is solid');
  check(!document.querySelector('[role="menuitem"]') || ![...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.includes('main file')), 'no menu item makes a main file');
  const guide = document.querySelector('.explorer-guide');
  check(guide && guide.dataset.depth === '1', 'an open folder draws the guide at its own depth');
  row('chapters').click(); await flush();
  // Opening a folder also selects it, and a new folder is made inside the
  // selection; drop it so the next one is made at the root as before.
  key(row('chapters'), 'Escape'); await flush();
  // A file-list change leaves a selected folder selected. The selection moves
  // only when the open file changes, not whenever the tree reports a change.
  row('chapters').click(); await flush();
  check(row('chapters').hasAttribute('data-selected'), 'a folder row is selected when clicked');
  session.addText('selection-check.tex', 'selection'); await flush();
  check(row('selection-check.tex'), 'the file added by the session appears in the tree');
  check(row('chapters').hasAttribute('data-selected'), 'a file-list change leaves a selected folder selected');
  check(!row('main.tex').hasAttribute('data-selected'), 'a file-list change does not move the selection to the open file');
  key(row('chapters'), 'Escape'); await flush();
  button('New folder').click(); await flush(); await name('New folder name', 'new');
  check(session.folders().includes('new'), 'created empty folder');
  row('new').click(); await flush(); button('New folder').click(); await flush(); await name('New folder name', 'sub');
  check(session.folders().includes('new/sub'), 'created nested folder');
  row('new/sub').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await flush();
  await name('Rename new/sub', 'renamed');
  check(session.folders().includes('new/renamed'), 'double click renames a folder');
  row('chapters').click(); await flush(); row('chapters/one.tex').click(); await flush();
  key(row('chapters/one.tex'), 'F2'); await flush(); await name('Rename chapters/one.tex', 'two.tex');
  check(session.paths.get(child) === 'chapters/two.tex', 'F2 renamed file');
  const transfer = new DataTransfer();
  row('chapters').dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  await flush(); check(session.paths.get(child) === 'empty/chapters/two.tex', 'drag moved entire folder');
  const toTop = new DataTransfer();
  row('empty/chapters').dispatchEvent(new DragEvent('dragstart', { dataTransfer: toTop, bubbles: true, cancelable: true }));
  document.querySelector('.explorer').dispatchEvent(new DragEvent('drop', { dataTransfer: toTop, bubbles: true, cancelable: true }));
  await flush(); check(session.paths.get(child) === 'chapters/two.tex', 'drop on sidebar moves to top level');
  await menu('chapters', 'Move to');
  const confirmMove = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Move');
  check(confirmMove, 'move dialog opened'); confirmMove.click(); await flush();
  check(session.paths.get(child) === 'chapters/two.tex', 'Move to root');
  await menu('chapters/two.tex', 'Duplicate');
  check(session.list().some((file) => file.path === 'chapters/two (2).tex'), 'duplicated file');
  await menu('new', 'Delete');
  const cancel = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Cancel' && button.getClientRects().length);
  cancel.click(); await flush(); check(session.folders().includes('new'), 'cancel preserves folders');
  await menu('new', 'Delete');
  const confirmDelete = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Delete' && button.getClientRects().length);
  confirmDelete.click(); await flush(); check(!session.folders().includes('new/renamed'), 'recursive delete');
  const upload = new DataTransfer(); upload.items.add(new File(['uploaded'], 'upload.tex', { type: 'text/plain' }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: upload, bubbles: true, cancelable: true }));
  await flush(); check(session.list().some((file) => file.path === 'empty/upload.tex'), 'external upload to folder');
  const mixedUpload = new DataTransfer();
  mixedUpload.items.add(new File(['generated'], 'snowflake.log', { type: 'text/plain' }));
  mixedUpload.items.add(new File(['valid'], 'mixed-valid.tex', { type: 'text/plain' }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: mixedUpload, bubbles: true, cancelable: true }));
  await flush();
  check(session.list().some((file) => file.path === 'empty/mixed-valid.tex'), 'valid file uploads beside an unsupported file');
  check(!session.list().some((file) => file.path.endsWith('snowflake.log')), 'unsupported file is skipped');
  const warning = document.querySelector('.upload-warning');
  check(warning?.textContent.includes('snowflake.log') && warning.textContent.includes('.tex') && warning.textContent.includes('.png'),
    'unsupported upload warning names the file and allowed extensions');
  check(warning.classList.contains('upload-warning'), 'unsupported upload warning uses warning tone');
  check(![...document.querySelectorAll('.upload-warning')].some((node) => node.textContent.includes('left out stay on your computer')), 'a skipped log file gets no scripts hint');
  const scriptUpload = new DataTransfer();
  scriptUpload.items.add(new File(['x <- 1'], 'analysis.R', { type: 'text/plain' }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: scriptUpload, bubbles: true, cancelable: true }));
  await flush();
  check([...document.querySelectorAll('.upload-warning')].some((node) => node.textContent.includes('left out stay on your computer')), 'a skipped script says where scripts belong');
  check(!session.list().some((file) => file.path.endsWith('analysis.R')), 'the script is not uploaded');
  const originalUpload = session.list().find((file) => file.path === 'empty/upload.tex');
  const replacement = new DataTransfer(); replacement.items.add(new File(['changed'], 'UPLOAD.tex', { type: 'text/plain' }));
  // Skip leaves a conflicting upload alone; Escape dismisses the next conflict.
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: replacement, bubbles: true, cancelable: true })); await flush();
  const skip = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Skip' && button.getClientRects().length);
  check(skip, 'upload collision dialog offers skip'); skip.click(); await flush();
  check(session.textOf(originalUpload.id).toString() === 'uploaded', 'Skip keeps the existing contents');
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: replacement, bubbles: true, cancelable: true })); await flush();
  key(document.activeElement, 'Escape'); await flush();
  check(!document.querySelector('[role="dialog"][data-state="open"]'), 'Escape closes the upload collision dialog');
  check(session.textOf(originalUpload.id).toString() === 'uploaded', 'Escape keeps the existing contents');
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: replacement, bubbles: true, cancelable: true }));
  await flush();
  const replace = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Replace' && button.getClientRects().length);
  check(replace, 'upload collision dialog offers replace'); replace.click(); await flush();
  check(session.textOf(originalUpload.id).toString() === 'changed', 'text replacement changes contents');
  check(session.list().some((file) => file.id === originalUpload.id && file.path === 'empty/upload.tex'), 'replacement keeps the existing id and original path casing');
  check(!session.list().some((file) => file.path === 'empty/upload (2).tex'), 'upload replacement does not create a duplicate');
  const asset = new DataTransfer(); asset.items.add(new File([new Uint8Array([1, 2, 3])], 'plot.png', { type: 'image/png' }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: asset, bubbles: true, cancelable: true })); await flush();
  const originalAsset = session.list().find((file) => file.path === 'empty/plot.png');
  check(originalAsset?.sha === await sha256Hex(new Uint8Array([1, 2, 3])), 'figure upload stores its content digest');
  const replacementAsset = new DataTransfer(); replacementAsset.items.add(new File([new Uint8Array([4, 5, 6])], 'plot.png', { type: 'image/png' }));
  row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: replacementAsset, bubbles: true, cancelable: true })); await flush();
  const replaceAsset = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Replace' && button.getClientRects().length);
  check(replaceAsset, 'asset collision dialog offers replace'); replaceAsset.click(); await flush();
  const updatedAsset = session.list().find((file) => file.id === originalAsset.id);
  check(updatedAsset?.path === 'empty/plot.png' && updatedAsset.sha === await sha256Hex(new Uint8Array([4, 5, 6])), 'asset replacement retains its id and path while changing digest');
  // Apply to all is offered only when a later file in the same upload also conflicts,
  // starts unticked each time, and applies the pressed choice to the rest of that upload.
  const batch = (round, ...names) => { const dt = new DataTransfer(); names.forEach((n) => dt.items.add(new File([round + ' ' + n], n, { type: 'text/plain' }))); return dt; };
  const dropInEmpty = (dt) => row('empty').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  const pressed = (text) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === text && button.getClientRects().length);
  const applyBox = () => [...document.querySelectorAll('label')].find((label) => label.textContent.trim() === 'Apply to all')?.querySelector('input');
  const dialogOpen = () => !!document.querySelector('[role="dialog"][data-state="open"]');
  const contentsOf = (path) => session.textOf(session.list().find((file) => file.path === path).id).toString();
  dropInEmpty(batch('first', 'batch-one.tex', 'batch-two.tex')); await flush();
  check(session.list().some((file) => file.path === 'empty/batch-two.tex'), 'batch files upload without a collision');
  dropInEmpty(batch('second', 'batch-one.tex', 'batch-two.tex')); await flush();
  check(applyBox() && applyBox().checked === false, 'apply to all is offered unticked for two conflicting files');
  applyBox().click(); await flush();
  pressed('Replace').click(); await flush();
  check(!dialogOpen() && !pressed('Replace'), 'apply to all replaces the second file without asking again');
  check(contentsOf('empty/batch-one.tex') === 'second batch-one.tex' && contentsOf('empty/batch-two.tex') === 'second batch-two.tex',
    'apply to all replaces both files with the uploaded contents');
  dropInEmpty(batch('third', 'batch-one.tex', 'batch-two.tex')); await flush();
  check(applyBox() && applyBox().checked === false, 'the next upload offers apply to all unticked again');
  applyBox().click(); await flush();
  pressed('Skip').click(); await flush();
  check(!dialogOpen() && contentsOf('empty/batch-one.tex') === 'second batch-one.tex' && contentsOf('empty/batch-two.tex') === 'second batch-two.tex',
    'apply to all skip leaves both conflicting files alone');
  dropInEmpty(batch('fourth', 'batch-one.tex')); await flush();
  check(dialogOpen() && !applyBox(), 'a single conflicting file shows no apply to all');
  pressed('Skip').click(); await flush();
  // A ZIP dropped on the explorer is the paper inside it. This is the only
  // way an existing paper gets in, so it is checked where it happens rather
  // than on the landing page it used to live on.
  const imported = new DataTransfer();
  imported.items.add(new File([Uint8Array.from(atob(${JSON.stringify(archive)}), c => c.charCodeAt(0))], 'paper.zip', { type: 'application/zip' }));
  document.querySelector('.explorer').dispatchEvent(new DragEvent('drop', { dataTransfer: imported, bubbles: true, cancelable: true }));
  await flush(); await flush();
  const after = session.list().map((file) => file.path);
  check(after.includes('report.qmd'), 'the archive lands without its wrapper folder: ' + after.join(', '));
  check(after.includes('chapters/one.qmd'), 'nested files keep their place inside the archive');
  check(after.includes('fig/plot.png'), 'figures come with it');
  check(!after.includes('report.html') && !after.some((path) => path.startsWith('_freeze/')),
    'what Quarto renders is left behind: ' + after.join(', '));
  check(session.paths.get(main) === 'main.tex', 'importing a paper does not rename the open file');
  // What the archive left out is listed once the import is done.
  const omittedList = document.querySelector('.omitted-files')?.textContent ?? '';
  check(omittedList.includes('report.html') && omittedList.includes('_freeze/cache.json'), 'the omitted files dialog lists them: ' + omittedList);
  pressed('Close').click(); await flush();
  check(!dialogOpen(), 'the omitted files dialog closes');
  component.$set({ mayEdit: false }); await flush();
  check(!button('New folder'), 'read-only toolbar');
  check(!document.querySelector('[draggable="true"]'), 'read-only drag disabled');
  row('main.tex').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await flush();
  check(!button('Rename main.tex'), 'read-only double click cannot rename');
  return { passed: true, files: session.list().map((file) => file.path) };
};
window.sharingSetup = async () => {
  component.$destroy(); session.leave();
  document.body.style.width = '100%';
  document.body.style.height = '100vh';
  document.body.style.paddingTop = '0';
  window.shareRequests = [];
  window.copiedLink = '';
  let linkNumber = 0;
  let snapshot = { slug: 'paper', can_share: true, url: '/docs/paper',
    owner: { name: 'Alice', provider: 'github' },
    publishers: 'anyone', editors: 'anyone', suggesters: 'anyone', commenters_policy: 'anyone',
    links: [], tokens: [] };
  window.fetch = async (_url, options = {}) => {
    if (options.method !== 'POST') return new Response(JSON.stringify(snapshot));
    const body = JSON.parse(options.body);
    window.shareRequests.push(body);
    let created;
    if (body.create) {
      const key = body.create.role + "-token-" + (++linkNumber);
      const id = String(linkNumber).padStart(16, '0');
      snapshot.links = [...snapshot.links, {
        id, role: body.create.role, name: body.create.name, key,
        url: 'https://example.test/docs/paper#k=' + key,
        since: '2026-01-01T00:00:00Z',
        until: body.create.until === 'never' ? '' : '2027-03-05T00:00:00Z',
        budget: body.create.budget,
      }];
      created = { id, kind: 'link', url: 'https://example.test/docs/paper#k=' + key };
    }
    if (body.revoke) snapshot.links = snapshot.links.filter((link) => link.id !== body.revoke.id);
    return new Response(JSON.stringify({ ...snapshot, created }));
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value) => { window.copiedLink = value; } } });
  const snippet = (html) => createRawSnippet(() => ({ render: () => html }));
  window.testNav = createClassComponent({ component: Nav, target: document.body, props: {
    children: snippet('<span>Example project</span>'),
    tools: snippet('<div><button>View</button><button>Share</button></div>'),
  } });
  window.testShare = createClassComponent({ component: Share, target: document.body, props: {
    open: true,
    slug: 'paper',
    canShare: true,
  } });
  await flush();
};
// A word in the panel that is not an aria-label: the form's own submit
// button says "Create link" or "Save" and belongs to whichever form is
// open, which is the one thing the panel never has two of.
const word = (says) => [...document.querySelectorAll('.share-form button')]
  .find((node) => node.textContent.trim() === says);
const addLink = () => document.querySelector('[data-share-new]');

window.sharingCheck = async () => {
  // The links are the whole of the sharing: there is no access setting beside
  // them, and the owner has no link of their own here; they open the document
  // from the main page.
  check(!button('Copy your link'), 'the owner is not offered a link of their own');
  check(!document.querySelector('[aria-label="General access"]'), 'no general access setting');
  check(document.body.textContent.includes('No sharing links yet.'), 'an empty list says so in one line');
  check(!button('Copy Read link'), 'a read link has to be created before it can be copied');
  check(!document.querySelector('input[readonly]'), 'raw URLs are hidden');
  check(!document.querySelector('.share-form'), 'no form until one is asked for');
  addLink().click(); await flush();
  check(document.querySelectorAll('.share-form').length === 1,
    'creating opens one form');
  word('Create link').click(); await flush();
  check(!document.querySelector('.share-form'), 'and it collapses once the link exists');
  check(window.shareRequests.at(-1).create.kind === 'link' && window.shareRequests.at(-1).create.role === 'reader',
    'the new link is a read link by default');
  button('Copy Read link').click(); await flush();
  check(window.copiedLink.includes('#k=reader-token-'), 'a read link carries its key');
  addLink().click(); await flush();
  const permission = document.querySelector('.share-form select');
  permission.value = 'editor'; permission.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
  // The budget is a field of the same form, shown with the other fields.
  const editBudget = document.querySelector('.share-form input[type="number"]');
  editBudget.value = '8'; editBudget.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
  word('Create link').click(); await flush();
  check(window.shareRequests.at(-1).create.name === '', 'a link is not named unless asked');
  check(window.shareRequests.at(-1).create.budget === 8, 'the link budget reaches the share change');
  check(document.body.textContent.includes('Edit link') && document.body.textContent.includes('Edit ·'),
    'link metadata is shown on its row');
  check(button('Copy Edit link'), 'new edit link can be copied');
  button('Copy Edit link').click(); await flush();
  check(window.copiedLink.includes('#k='), 'copies access token link');
  check(button('Revoke Edit link') && !button('More actions for Edit link'), 'a row is revoked with its trash button, with no menu');
  window.testShare.$set({ open: false }); await flush();
  // The bar carries no status of its own any more: warnings go in the
  // Reader's status row under it, where they are readable, not squeezed
  // between the file name and the icons.
  check(!document.querySelector('nav [role="status"]'), 'the bar prints no status text');
  return true;
};

window.shareSidebarCheck = async () => {
  window.testShare.$set({ open: true, inline: true, onclose: () => window.testShare.$set({ open: false }) });
  await flush();
  const panel = document.querySelector('.share-sidebar');
  check(panel && !panel.closest('[role="dialog"]'), 'sharing opens inside a panel');
  panel.style.width = '384px';
  panel.style.height = '320px';
  await flush();
  check(panel.scrollWidth <= panel.clientWidth + 1, 'sharing controls fit the fixed sidebar width');
  panel.style.width = '260px'; await flush();
  check(panel.scrollWidth <= panel.clientWidth + 1, 'controls fit when the workspace is narrow');
  // The form is the widest thing in here, so it is the one to measure.
  addLink().click(); await flush();
  check(panel.scrollWidth <= panel.clientWidth + 1, 'and so does the form when one is open');
  word('Cancel').click(); await flush();
  button('Copy Read link').click(); await flush();
  check(window.copiedLink.includes('#k=reader-token-'), 'sidebar copies the read link');
  check(!panel.textContent.includes('Document link'), 'no duplicate document link');
  check(!panel.querySelector('input[readonly]'), 'sidebar hides raw URL fields');
  const writeClipboard = navigator.clipboard.writeText;
  navigator.clipboard.writeText = async () => { throw new Error('blocked'); };
  button('Copy Read link').click(); await flush();
  check(button('Text to copy manually')?.value.includes('#k=reader-token-'), 'blocked clipboard exposes selectable fallback');
  navigator.clipboard.writeText = writeClipboard;
  button('Copy Read link').click(); await flush();
  check(!button('Text to copy manually'), 'successful copy hides manual fallback');
  check(!button('Close sharing'), 'sharing uses the activity rail to close like other sidebars');
  return true;
};

window.panelTypographyCheck = async () => {
  const samples = [];
  const mounted = [];
  for (const [component, props] of [[Files, {}]]) {
    const host = document.createElement('div');
    host.style.cssText = 'display:flex;flex-direction:column;width:360px;height:500px';
    document.body.append(host);
    const instance = createClassComponent({ component, target: host, props });
    mounted.push({ instance, host });
    await flush();
    const panel = host.querySelector('.panel');
    const title = host.querySelector('h2.sr-only');
    check(panel && title, 'every panel retains an accessible heading');
    check(!host.querySelector('.panel-header, .panel-title'), 'no visible title row');
    const titleStyle = getComputedStyle(title);
    check(titleStyle.position === 'absolute' && title.getBoundingClientRect().height <= 1, 'accessible heading takes no layout space');
    const bodyStyle = getComputedStyle(panel);
    samples.push([bodyStyle.fontFamily, bodyStyle.fontSize, bodyStyle.lineHeight, bodyStyle.padding]);
  }
  check(samples.every((sample) => JSON.stringify(sample) === JSON.stringify(samples[0])), 'the plain sidebar panels have identical base typography and padding');

  // A panel whose body is a tab strip puts the padding on each pane instead,
  // so that the strip is flush to the top of the panel and runs its full
  // width. The reader must not be able to tell the two arrangements apart:
  // what a pane holds has to sit exactly where a plain panel's contents sit.
  for (const [component, props] of [[Collaboration, {}], [Diagnostics, {}], [Agent, { open: true, slug: 'paper', canShare: true }]]) {
    const host = document.createElement('div');
    host.style.cssText = 'display:flex;flex-direction:column;width:360px;height:500px';
    document.body.append(host);
    const instance = createClassComponent({ component, target: host, props });
    mounted.push({ instance, host });
    await flush();
    const panel = host.querySelector('.panel.panel-tabbed');
    const strip = host.querySelector('.panel-tabs');
    const pane = [...host.querySelectorAll('[role="tabpanel"]')].find((node) => !node.hidden);
    check(panel && strip && pane, 'a tabbed panel draws a strip and an open pane');
    check(parseFloat(getComputedStyle(panel).paddingTop) === 0, 'the panel keeps no padding of its own');
    check(Math.abs(strip.getBoundingClientRect().top - panel.getBoundingClientRect().top) < 1
      && Math.abs(strip.getBoundingClientRect().width - panel.getBoundingClientRect().width) < 1,
      'the strip is flush to the top of the panel and runs its full width');
    const paneStyle = getComputedStyle(pane);
    check(JSON.stringify([paneStyle.fontFamily, paneStyle.fontSize, paneStyle.lineHeight, paneStyle.padding])
      === JSON.stringify(samples[0]), 'a pane matches the typography and padding of a plain panel');
  }
  for (const { instance, host } of mounted) { instance.$destroy(); host.remove(); }
  return true;
};

window.filesCheckReady = true;
`;

writeFileSync(entry, source);
let server;
let browser;
let socket;
try {
  await build({
    configFile: false,
    root: join(root, "web"),
    plugins: [tailwindcss(), svelte()],
    logLevel: "error",
    build: {
      outDir: output,
      emptyOutDir: true,
      lib: { entry, formats: ["es"], fileName: () => "files-check.js", cssFileName: "files-check" },
      rollupOptions: { output: { codeSplitting: false } },
    },
  });

  server = createServer((request, response) => {
    if (request.url === "/files-check.css") {
      response.setHeader("Content-Type", "text/css");
      response.end(readFileSync(join(output, "files-check.css")));
      return;
    }
    if (request.url === "/files-check.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(readFileSync(join(output, "files-check.js")));
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/files-check.css"></head><body style="width:340px;height:720px"><script type="module" src="/files-check.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const httpPort = typeof address === "object" && address ? address.port : 0;
  if (!httpPort) throw new Error("local editor server did not start");

  browser = spawnChromium(profile, port, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
  ]);
  const page = await connectChromiumPage(profile, port);
  socket = page.socket;
  const { send, evaluate } = page;
  await send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    ready = await evaluate("Boolean(window.filesCheckReady && document.querySelector('[role=tree]'))");
    if (ready) break;
    await pause(100);
  }
  assert.equal(ready, true, "Editor did not mount in Chromium");
  assert.equal(await evaluate("contextCheck()"), true);
  if (process.env.FILES_MENU_SCREENSHOT) {
    const menuScreenshot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(process.env.FILES_MENU_SCREENSHOT, Buffer.from(menuScreenshot.data, "base64"));
  }
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  assert.equal(await evaluate("contextCheck(true)"), true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  await evaluate("document.body.style.paddingTop = '0px'");
  const screenshot = await send("Page.captureScreenshot", { format: "png" });
  if (process.env.FILES_SCREENSHOT) writeFileSync(process.env.FILES_SCREENSHOT, Buffer.from(screenshot.data, "base64"));
  const result = await evaluate("filesCheck()");
  assert.equal(result.passed, true);
  await evaluate("sharingSetup()");
  if (process.env.SHARE_SCREENSHOT) {
    await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 820, deviceScaleFactor: 1, mobile: false });
    await evaluate("new Promise(r => setTimeout(r, 100))");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(process.env.SHARE_SCREENSHOT, Buffer.from(shot.data, "base64"));
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 780, height: 437, deviceScaleFactor: 1, mobile: false });
  assert.equal(await evaluate("sharingCheck()"), true);
  assert.equal(await evaluate("shareSidebarCheck()"), true);
  assert.equal(await evaluate("panelTypographyCheck()"), true);
  if (process.env.SHARE_SCREENSHOT) {
    await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.querySelector('.share-sidebar').style.cssText = 'width:384px;height:800px;background:var(--color-sidebar)' ");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(process.env.SHARE_SCREENSHOT, Buffer.from(shot.data, "base64"));
  }
  console.log("files-browser: creation, nesting, rename, keyboard, drag/drop, move dialog, duplication, delete, uploads, collisions, read-only, sharing and navbar passed");
} finally {
  socket?.close();
  await stopBrowserProcess(browser);
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
