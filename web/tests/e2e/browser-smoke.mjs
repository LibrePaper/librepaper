// The reader, in a real browser.
//
// The protocol tests in `librepaper/src/tests/` prove the server and
// `collab.js` agree. They say nothing about the page a person actually looks
// at: whether the frame gets painted, whether a reader sees an edit arrive,
// whether the badge says the true thing when the socket is down. That is what
// this does -- headless Chromium over the DevTools protocol, against a real
// `librepaper admin serve` on a temporary directory.
//
// Usage: LIBREPAPER_TEST_POSTGRES_URL=<administrative postgres url> \
//        browser-smoke.mjs <path-to-librepaper-binary>
// The server and its throwaway database come from `tests/helpers/deployment.mjs`,
// which signs one account in; every document here is that account's. Nothing
// here touches a deployment or any storage but its own temporary one.

import { spawn, execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import http from "node:http";
import { deploymentBinary, sessionCookie, startDeployment } from "../helpers/deployment.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { createProtocol, stopBrowserProcess } from "../helpers/browser-driver.mjs";

const binary = process.argv[2] || deploymentBinary();
if (!existsSync(binary)) {
  console.error(`browser: no librepaper binary at ${binary}; run \`make build\` first`);
  process.exit(1);
}
const chromium = requireChromiumExecutable();

const deployment = await startDeployment({ label: "smoke", binary: resolve(binary) });
if (deployment.unavailable) {
  console.error(`browser: ${deployment.unavailable}`);
  process.exit(1);
}
const data = deployment.data;
const PORT = new URL(deployment.base).port;
const BASE = `http://localhost:${PORT}`;
// The signed-in account's session as a tab's cookie: what the browser holds
// after signing in.
const SESSION = {
  name: "librepaper_session",
  value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
  domain: "localhost",
  path: "/",
};
let failures = 0;
const results = [];

function check(what, condition, detail = "") {
  results.push({ what, ok: Boolean(condition), detail });
  if (!condition) failures += 1;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = String(error);
    }
    await wait(150);
  }
  return null;
}

async function requiredUntil(what, predicate, timeout = 15000) {
  const found = await until(what, predicate, timeout);
  if (!found) throw new Error(`timed out waiting for ${what}`);
  return found;
}

async function reloadPage(tab, what) {
  await requiredUntil(`${what} is safe to reload`, () =>
    tab.eval(`return window.dispatchEvent(new Event("beforeunload", { cancelable: true }));`),
  );
  const previousOrigin = await tab.eval(`return performance.timeOrigin`);
  await tab.send("Page.reload");
  await requiredUntil(`${what} reload`, () =>
    tab.eval(`return performance.timeOrigin !== ${JSON.stringify(previousOrigin)}`),
  );
}

/* ------------------------------------------------------------- the browser */

let chrome = null;
function browserStartupFailure(child, spawnError) {
  if (spawnError) return `Chromium failed to spawn: ${spawnError.message}`;
  if (child.exitCode !== null || child.signalCode !== null) {
    return `Chromium exited before DevTools was ready (code=${child.exitCode}, signal=${child.signalCode})`;
  }
  return null;
}

async function waitForDebugPort(child, portFile, getSpawnError) {
  for (let tries = 0; tries < 100; tries++) {
    const failure = browserStartupFailure(child, getSpawnError());
    if (failure) throw new Error(failure);
    try {
      const port = Number(readFileSync(portFile, "utf8").split(/\r?\n/, 1)[0]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    } catch {}
    await wait(150);
  }
  throw new Error(`Chromium did not publish a valid DevTools port in ${portFile}`);
}

async function connect(port, child, getSpawnError) {
  for (let tries = 0; tries < 100; tries++) {
    const failure = browserStartupFailure(child, getSpawnError());
    if (failure) throw new Error(failure);
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
      return list.webSocketDebuggerUrl;
    } catch {
      await wait(150);
    }
  }
  throw new Error("chromium never opened its debugging port");
}

/// One tab, with just enough of the DevTools protocol to drive a page.
class Tab {
  constructor(socket, send, sessionId) {
    this.socket = socket;
    this.protocol = send;
    this.sessionId = sessionId;
    this.console = [];
    // Every URL this page asked the network for, so a check can say that
    // something was fetched once and not twice -- which is the only way to
    // show that a cache is doing its job rather than merely being present.
    this.requests = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if ((message.sessionId || null) !== (this.sessionId || null)) return;
      if (message.method === "Network.requestWillBeSent") {
        this.requests.push(message.params?.request?.url || "");
      }
      if (
        message.method === "Runtime.consoleAPICalled" ||
        message.method === "Log.entryAdded" ||
        // An uncaught exception is the thing worth knowing when a page does
        // not come up, and it arrives on its own channel rather than as a
        // console message. Without this a broken component shows up only as
        // "no editor mounted", which says what did not happen and not why.
        message.method === "Runtime.exceptionThrown"
      ) {
        this.console.push(JSON.stringify(message.params).slice(0, 400));
      }
    });
  }

  send(method, params = {}) {
    return this.protocol(method, params, this.sessionId);
  }

  /// Evaluates in the page and returns the value. `await` works.
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300));
    }
    return result.result.value;
  }

  /// The same, inside the document frame -- which is a different origin, so it
  /// is reached as its own target rather than through the parent. The slug
  /// picks this tab's frame out of every tab's: `Target.getTargets` answers
  /// for the whole browser, and several documents are open at once here.
  async evalInFrame(expression, slug, prefix = "raw") {
    const { targetInfos } = await this.send("Target.getTargets");
    const matching = targetInfos.filter(
      (one) => one.type === "iframe" && one.url.includes(`/${prefix}/` + slug + "/"),
    );
    // Target.getTargets lists the frames of every tab, and two tabs on the same
    // document have frames at the same address. A cross-origin frame's target
    // names the frame that holds it (`parentFrameId`), and this tab's frame
    // tree, which leaves such frames out, holds that frame: so it says which
    // target is ours.
    const own = new Set();
    try {
      const { frameTree } = await this.send("Page.getFrameTree");
      const walk = (node) => { own.add(node.frame.id); for (const child of node.childFrames || []) walk(child); };
      walk(frameTree);
    } catch { /* fall back to the first match below */ }
    const frame = matching.find((one) => own.has(one.parentFrameId)) || matching[0];
    if (!frame) return null;
    const { sessionId } = await this.send("Target.attachToTarget", {
      targetId: frame.targetId,
      flatten: true,
    });
    const inner = new Tab(this.socket, this.protocol, sessionId);
    await inner.send("Runtime.enable");
    return inner.eval(expression);
  }

  /// A paged document's PDF pages, as text: pdf.js paints an invisible text
  /// layer behind each page's canvas for selection and search, and that
  /// layer is this frame's only readable trace of what actually rendered --
  /// the bytes themselves arrive over `postMessage`, not as a navigable src
  /// this class can otherwise inspect (see `Preview.svelte`'s `tell`).
  async pdfText(slug) {
    return this.evalInFrame(
      `return [...document.querySelectorAll(".textLayer, [class*=textLayer]")].map((l) => l.textContent).join(" ")`,
      slug,
      "pdf",
    );
  }
}

let socket = null;

async function openTab(url, cookies = [], { ownProfile = false } = {}) {
  // A browser context of its own means a cookie jar of its own. Without it a
  // tab opened after a signed-in one is signed in too, and a test that means
  // to be an anonymous reader is quietly the owner.
  const context = ownProfile
    ? (await root.send("Target.createBrowserContext")).browserContextId
    : undefined;
  const { targetId } = await root.send("Target.createTarget", {
    url: "about:blank",
    ...(context ? { browserContextId: context } : {}),
  });
  const { sessionId } = await root.send("Target.attachToTarget", { targetId, flatten: true });
  const tab = new Tab(socket, root.protocol, sessionId);
  await tab.send("Page.enable");
  await tab.send("Runtime.enable");
  await tab.send("Log.enable");
  await tab.send("Network.enable");
  // Wide enough that the reader's split layout renders the source pane
  // rather than collapsing to a single narrow-window pane -- the default
  // headless viewport is narrow enough that `.cm-content` mounts but stays
  // a zero-size, unfocusable element.
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  for (const cookie of cookies) await tab.send("Network.setCookie", cookie);
  await tab.send("Page.navigate", { url });
  return tab;
}

async function selectPdf(tab, slug, { waitFrame = true } = {}) {
  const clickAt = async (selector, description) => {
    const { x, y } = await requiredUntil(description, () => tab.eval(`
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || getComputedStyle(element).visibility === "hidden") return null;
      // An unplaced menu parks off screen until Zag positions it.
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    `));
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await tab.send("Input.dispatchMouseEvent", {
        type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0,
      });
    }
  };

  // A click in the first moments after load can be closed again by the
  // loading reader, so the View menu is opened again until its item shows.
  const pdfItem = '[data-value="format-pdf"]';
  const pdfShown = () => tab.eval(`
    const item = document.querySelector(${JSON.stringify(pdfItem)});
    return Boolean(item && item.getClientRects().length
      && item.getAttribute("aria-disabled") !== "true" && !item.hasAttribute("disabled"));
  `);
  let shown = false;
  for (let attempt = 0; attempt < 4 && !shown; attempt += 1) {
    await clickAt('button[data-menubar="view"]', "the View menu");
    shown = Boolean(await until("the enabled PDF format menu item", pdfShown, 2000));
  }
  if (!shown) throw new Error("timed out waiting for the enabled PDF format menu item");
  await clickAt(pdfItem, "the visible PDF format menu item");
  if (waitFrame) {
    const frameUrl = await until("the PDF preview frame", () => tab.eval(`
      const src = document.querySelector('iframe[title="Document"]')?.getAttribute("src");
      return src?.includes("/pdf/${slug}/") ? src : null;
    `));
    if (!frameUrl) {
      const src = await tab.eval(`return document.querySelector('iframe[title="Document"]')?.getAttribute("src") || "missing"`);
      throw new Error(`timed out waiting for the PDF preview frame; iframe src=${src}`);
    }
  }
}

let root = null;

/// Types the way a person does: focus the editor, put the caret where it
/// belongs, and send real key and text events. Reaching into CodeMirror's
/// internals would test this script's knowledge of CodeMirror rather than the
/// editor.
async function focusEditor(tab) {
  await tab.eval(`
    const editor = document.querySelector(".cm-content");
    if (!editor) throw new Error("no editor mounted");
    editor.focus();
    return true;
  `);
}

async function press(tab, key, code, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"]) {
    await tab.send("Input.dispatchKeyEvent", { type, key, code, modifiers });
  }
}

/// Appends at the end of the document.
async function appendText(tab, text) {
  await focusEditor(tab);
  await press(tab, "End", "End", 2); // Ctrl-End: the end of the document
  await tab.send("Input.insertText", { text });
}

/// Replaces the whole document.
async function setText(tab, text) {
  await focusEditor(tab);
  await press(tab, "a", "KeyA", 2); // Ctrl-A
  await tab.send("Input.insertText", { text });
}

// The names Vim mode reads out of `<...>` in a key sequence below. Vim's own
// command-line input reads `keyCode` for Enter and Escape rather than `key`,
// so those two carry the legacy code CDP does not infer on its own.
const VIM_SPECIAL = {
  Esc: { key: "Escape", keyCode: 27 },
  Enter: { key: "Enter", keyCode: 13 },
};

/// Sends a sequence of real keydown/keyup pairs, the way `ihello<Esc>` is
/// read: one character at a time, with `<Esc>` and `<Enter>` as named keys.
/// Vim mode reads the keyboard, not a paste, so `Input.insertText` -- which
/// is what `appendText` and `setText` use -- would never reach it; a letter
/// has to carry `text` for the browser to also treat it as typed, same as
/// Puppeteer's own `type()` does, so that a key Vim does not claim still
/// inserts its letter.
async function vimKeys(tab, sequence) {
  await focusEditor(tab);
  for (const [token, name] of sequence.matchAll(/<(\w+)>|[\s\S]/g)) {
    if (name) {
      const special = VIM_SPECIAL[name];
      if (!special) throw new Error(`vimKeys: no such key <${name}>`);
      const { key, keyCode } = special;
      const event = { key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
      await tab.send("Input.dispatchKeyEvent", { type: "keyDown", ...event });
      await tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    } else {
      await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: token, text: token });
      await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: token });
    }
    // Entering command-line mode moves the focus to the panel's own input,
    // which a handler does asynchronously; the next key is for whichever
    // element ends up focused.
    await wait(20);
  }
}

/* ----------------------------------------------------------------- the run */

const MARKDOWN = "# A Paper\n\nThe first paragraph.\n";
const ORG = "#+TITLE: An Org Paper\n\n* TODO Methods\n\nThe org paragraph with *bold* and $x^2$.\n";

async function run() {
  await requiredUntil("the server", async () => (await fetch(`${BASE}/api/config`)).ok);

  let chromeSpawnError = null;
  const chromeProfile = join(data, "chrome");
  chrome = spawn(
    chromium,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      `--user-data-dir=${chromeProfile}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  chrome.once("error", (error) => { chromeSpawnError = error; });
  const debugPort = await waitForDebugPort(chrome, join(chromeProfile, "DevToolsActivePort"), () => chromeSpawnError);
  const endpoint = await connect(debugPort, chrome, () => chromeSpawnError);
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  root = new Tab(socket, createProtocol(socket), null);

  /* --- 1. editing: the frame is painted from the source, in the browser --- */

  // Its own browser context, signed in as the deployment's account; this tab
  // is reused well past here, in the persistence and offline checks below.
  const doc = await deployment.publish({
    title: "A Paper",
    source: MARKDOWN,
    source_format: "markdown",
  });
  const slug = doc.slug;
  const editor = await openTab(`${BASE}/docs/${slug}`, [
    SESSION,
  ], { ownProfile: true });
  const painted = await until("the frame is painted", async () =>
    (await editor.evalInFrame("return document.body.innerText", slug)) ?.includes("The first paragraph."),
  );
  check(
    "an editor's browser renders the source into the frame",
    painted,
    painted ? "" : `console: ${editor.console.slice(-3).join(" | ")}`,
  );

  // Typing reaches the frame, which is the whole editing loop.
  await appendText(editor, "\n\nA sentence typed in the browser.\n");
  const typed = await until("typing reaches the frame", async () =>
    (await editor.evalInFrame("return document.body.innerText", slug))?.includes("typed in the browser"),
  );
  check("what is typed is rendered into the frame", typed);

  // A live preview must also advance while typing continues without a pause.
  await appendText(editor, "\n\nContinuous typing ");
  let liveWhileTyping = false;
  for (let i = 0; i < 25; i++) {
    await editor.send("Input.insertText", { text: "word " });
    if ((await editor.evalInFrame("return document.body.innerText", slug))?.includes("Continuous typing")) {
      liveWhileTyping = true;
    }
    await wait(100);
  }
  check("the preview advances during continuous typing", liveWhileTyping);

  /* --- 1b. Org: the same loop for an Org document --- */

  // Org is rendered to HTML in the browser by a WebAssembly module, the same
  // way Markdown is, so the same loop must hold for it.
  const orgDoc = await deployment.publish({
    title: "An Org Paper",
    source: ORG,
    source_format: "org",
  });
  const orgSlug = orgDoc.slug;
  const orgEditor = await openTab(`${BASE}/docs/${orgSlug}`, [
    SESSION,
  ], { ownProfile: true });
  const orgPainted = await until("the Org frame is painted", async () =>
    (await orgEditor.evalInFrame("return document.body.innerText", orgSlug))?.includes("The org paragraph with bold"),
  );
  check(
    "an Org document is rendered into the frame",
    orgPainted,
    orgPainted ? "" : `console: ${orgEditor.console.slice(-3).join(" | ")}`,
  );

  const orgTodo = await orgEditor.evalInFrame(`return document.querySelector("span.todo")?.textContent`, orgSlug);
  check("an Org headline shows its TODO keyword", orgTodo === "TODO", String(orgTodo));

  const orgMath = await until("the Org math is typeset", () =>
    orgEditor.evalInFrame(`return Boolean(document.querySelector(".katex"))`, orgSlug),
    10000,
  );
  check("Org math is typeset in the frame", Boolean(orgMath));

  await appendText(orgEditor, "\n\nAn org sentence typed in the browser.\n");
  const orgTyped = await until("typing reaches the Org frame", async () =>
    (await orgEditor.evalInFrame("return document.body.innerText", orgSlug))?.includes("typed in the browser"),
  );
  check("what is typed in an Org document is rendered into the frame", orgTyped);

  // The tab stays open: the existing sections never close a tab; the browser
  // itself is closed at the end of the run.

  /* --- 2. read-only live updates ------------------------------------------ */

  // A document owned by somebody, so a second browser is a reader rather than
  // an editor. Reading takes a link, and publishing mints the read one, which
  // is what a reader is handed.
  const owned = await deployment.publish(
    { title: "Owned", source: "# Owned\n\nOriginal wording.\n", source_format: "markdown" },
  );
  check("publishing hands back a read link", /\/docs\/[^/]+\/[^/#?]+/.test(owned.share_url || ""), JSON.stringify(owned).slice(0, 120));
  const ownerTab = await openTab(`${BASE}/docs/${owned.slug}`, [
    SESSION,
  ]);
  const readerTab = await openTab(`${BASE}${owned.share_url}`, [], { ownProfile: true });
  const readerSees = await until("the reader renders", async () =>
    (await readerTab.evalInFrame("return document.body.innerText", owned.slug))?.includes("Original wording."),
  );
  check(
    "a reader renders the document without an editor",
    readerSees,
    readerSees ? "" : `console: ${readerTab.console.slice(-3).join(" | ")}`,
  );

  const noSource = await readerTab.eval(`return !!document.querySelector(".cm-content")`);
  check("a reader is not given an editor", noSource === false);

  await requiredUntil("the owner's editor", async () =>
    ownerTab.eval(`return !!document.querySelector(".cm-content")`),
  );
  await appendText(ownerTab, "\n\nAdded while the reader watched.\n");
  const live = await until("the reader sees the edit", async () =>
    (await readerTab.evalInFrame("return document.body.innerText", owned.slug))?.includes("while the reader watched"),
  );
  check("a reader sees an edit arrive without reloading", live);

  /* --- 3. an HTML document renders without running its scripts ------------- */

  const page = `<!doctype html><html><head><title>Notebook</title></head><body>
    <p id="prose">The original figure.</p>
    <script>document.body.dataset.ran = "yes";<\/script>
    </body></html>`;
  // Owned by the signed-in account, so the tabs below can edit it.
  const notebook = await deployment.publish({ title: "Notebook", source: page, source_format: "html" });
  const notebookTab = await openTab(`${BASE}/docs/${notebook.slug}`, [
    SESSION,
  ]);
  const notebookShown = await until("the notebook's content renders", async () =>
    (await notebookTab.evalInFrame("return document.body.innerText", notebook.slug))?.includes("original figure"),
  );
  check("an HTML document renders its authored content", notebookShown);
  const ran = await notebookTab.evalInFrame("return document.body.dataset.ran", notebook.slug);
  check("an HTML document's own scripts stay disabled", ran !== "yes", ran || "not run");

  // And an edit to it reaches a reader, which is what the reload is for.
  const secondNotebook = await openTab(`${BASE}/docs/${notebook.slug}`, [
    SESSION,
  ]);
  await requiredUntil("the second tab", async () =>
    (await secondNotebook.evalInFrame("return document.body.innerText", notebook.slug))?.includes("original figure"),
  );
  // The reader is the tab being looked at. A hidden tab skips its renders until
  // it is shown, and headless Chromium shows only one tab of a window, so the
  // reader is brought to the front the way a person would look at it.
  await secondNotebook.send("Page.bringToFront");
  await setText(notebookTab, page.replace("The original figure.", "The revised figure."));
  const notebookLive = await until(
    "the html reader sees the edit",
    async () =>
      (await secondNotebook.evalInFrame("return document.body.innerText", notebook.slug))?.includes("revised figure"),
    20000,
  );
  check("a reader of an HTML document sees an edit arrive", notebookLive);
  const stillRan = await secondNotebook.evalInFrame("return document.body.dataset.ran", notebook.slug);
  check("HTML live updates do not enable authored scripts", stillRan !== "yes", stillRan || "not run");

  /* --- 4. persistence badge, and offline recovery -------------------------- */

  const badge = await until("a persistence state", async () =>
    editor.eval(`return document.body.innerText.includes("saving") ? "saving" : "quiet"`),
  );
  check("the toolbar has a persistence state to report", badge !== null, `badge: ${badge}`);

  // Offline: the socket is cut, the badge says so, and what is typed survives
  // a reload because it is in this browser's own storage.
  await editor.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await appendText(editor, "\n\nTyped while offline.\n");
  const saidOffline = await until("the offline badge", async () =>
    editor.eval(`return document.body.innerText.includes("offline")`),
  );
  check("the toolbar says the socket is down rather than claiming saved", saidOffline);

  // Pending Annotations only paints once the Collaboration panel has been
  // visited -- an editor's default panel is Files -- so open it before the
  // comment is queued, or the queued draft is never in the DOM to find.
  await editor.eval(`
    const tab = [...document.querySelectorAll("button, a")].find((b) => [b.getAttribute("aria-label"), b.getAttribute("data-tip"), b.textContent.trim()].includes("Collaboration"));
    if (!tab) throw new Error("no Collaboration tab");
    tab.click();
    return true;
  `);

  await editor.evalInFrame(`
    parent.postMessage({ librepaper: true, type: "selection",
      selector: { exact: "The first paragraph.", prefix: "", suffix: "", position: 0 }
    }, ${JSON.stringify(BASE)});
    return true;
  `, slug);
  await requiredUntil("the comment button", () => editor.eval(`return Boolean(document.querySelector('#selectionbar [aria-label="Comment"]'))`));
  await editor.eval(`document.querySelector('#selectionbar [aria-label="Comment"]').click(); return true;`);
  await requiredUntil("the comment composer", () => editor.eval(`return Boolean(document.querySelector('#composer textarea[aria-label="Comment"]'))`));
  await editor.eval(`document.querySelector('#composer textarea[aria-label="Comment"]').focus(); return true;`);
  await editor.send("Input.insertText", { text: "A comment written offline." });
  await requiredUntil("the enabled Comment button", () => editor.eval(`return !document.querySelector("#composer [data-send]")?.disabled`));
  await editor.eval(`document.querySelector("#composer [data-send]").click(); return true;`);
  const draftKept = await until("the failed comment is retained", () => editor.eval(`
    const pending = document.querySelector('[aria-label="Unconfirmed comments"]');
    return pending?.querySelector("textarea")?.value === "A comment written offline.";
  `));
  const offlineCommentState = draftKept ? "" : await editor.eval(`return JSON.stringify({
    composer: document.querySelector('#composer textarea[aria-label="Comment"]')?.value ?? null,
    pending: document.querySelector('[aria-label="Unconfirmed comments"]')?.outerHTML.slice(0, 700) ?? null,
    status: [...document.querySelectorAll('[role="status"], [role="alert"]')].map((node) => node.textContent.trim()).slice(-4),
  })`);
  check("an offline comment keeps its full text for retry", draftKept, offlineCommentState.slice(0, 900));

  await editor.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const recovered = await until(
    "the offline edit reaches the server",
    // From inside the editor's own page, so the session cookie that owns
    // this document rides along -- a bare node-side fetch carries none.
    async () => editor.eval(`
      const response = await fetch("/api/documents/${slug}/source");
      const body = await response.json();
      return Boolean(body.source?.includes("Typed while offline."));
    `),
    20000,
  );
  check("what was typed offline reaches the server when the socket returns", recovered);

  await reloadPage(editor, "offline draft");
  await requiredUntil("the remote connection after reload", () => editor.eval(`
    return Boolean(document.querySelector('nav .presence') && !document.querySelector('nav .presence .presence-offline'));
  `), 20000);
  // Reconnection can confirm the submission before reload. A confirmed
  // comment must not be submitted a second time through Retry.
  const reloadedDraft = await until("the comment survives reload and hello", () => editor.eval(`
    const response = await fetch("/api/documents/${slug}/comments");
    const data = await response.json();
    return data.comments.filter((comment) => comment.body === "A comment written offline.").length === 1
      || document.querySelector('[aria-label="Unconfirmed comments"] textarea')?.value === "A comment written offline.";
  `));
  const reloadedState = reloadedDraft ? "" : await editor.eval(`return JSON.stringify({
    page: document.body.innerText.slice(-600),
    pending: document.querySelector('[aria-label="Unconfirmed comments"]')?.outerHTML.slice(0, 900) ?? null,
    saved: localStorage.getItem("librepaper-submissions-${slug}"),
  })`);
  check("the offline comment survives reload and the server snapshot", reloadedDraft, reloadedState.slice(0, 1300));
  const retryReady = reloadedDraft && await until("the retry control", () => editor.eval(`
    const card = document.querySelector('[aria-label="Unconfirmed comments"]');
    if (!card) return true;
    const details = card?.querySelector("details");
    if (!details) return false;
    details.open = true;
    const button = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Retry");
    return Boolean(button && !button.disabled);
  `));
  const retryControlDetail = retryReady ? "" : await editor.eval(`return JSON.stringify({
    remote: document.querySelector('nav .presence')?.getAttribute("aria-label") ?? null,
    pending: document.querySelector('[aria-label="Unconfirmed comments"]')?.outerHTML.slice(0, 900) ?? null,
    saved: localStorage.getItem("librepaper-submissions-${slug}"),
  })`);
  if (retryReady) await editor.eval(`
    if (!document.querySelector('[aria-label="Unconfirmed comments"]')) return true;
    const button = [...document.querySelectorAll('[aria-label="Unconfirmed comments"] button')].find((b) => b.textContent.trim() === "Retry");
    if (!button) throw new Error("Retry control disappeared before click");
    button.click();
    return true;
  `);
  check("the comment is confirmed or can be retried after reload", Boolean(retryReady), retryControlDetail.slice(0, 1300));
  const confirmed = await until("the recovered comment is confirmed", async () => {
    const count = await editor.eval(`
      const response = await fetch("/api/documents/${slug}/comments");
      const data = await response.json();
      return data.comments.filter((comment) => comment.body === "A comment written offline.").length;
    `);
    return count === 1 && await editor.eval(`return !document.querySelector('[aria-label="Unconfirmed comments"]') && JSON.parse(localStorage.getItem("librepaper-submissions-${slug}") || "[]").length === 0`);
  });
  const retryDetail = confirmed ? "" : await editor.eval(`
    const response = await fetch("/api/documents/${slug}/comments");
    const data = await response.json();
    const matches = (data.comments || []).filter((comment) => comment.body === "A comment written offline.");
    const pending = document.querySelector('[aria-label="Unconfirmed comments"]');
    return JSON.stringify({
      status: response.status,
      error: data.error || "",
      matches: matches.length,
      comments: matches,
      pending: pending?.outerHTML.slice(0, 900) || null,
      messages: [...document.querySelectorAll('[role="status"], [role="alert"]')].map((node) => node.textContent.trim()).slice(-5),
    });
  `);
  check("recovery stores exactly one comment and clears the confirmed draft", confirmed, retryDetail.slice(0, 1500));

  /* --- 5. a document that does not compile --------------------------------- */

  // Owned, like the notebook above: only an editor's browser compiles a
  // document locally (`renderers.warm`), and a reader only ever shows a
  // stored PDF -- of which a freshly published document has none.
  const broken = await deployment.publish({
    title: "Broken",
    source: "= A Paper\n\n$ x\n",
    source_format: "typst",
  });
  const brokenTab = await openTab(`${BASE}/docs/${broken.slug}`, [
    SESSION,
  ]);
  await selectPdf(brokenTab, broken.slug, { waitFrame: false });
  // The first Typst document in this profile downloads the engine from the
  // asset mirror (11 MB), which takes most of a minute on a slow connection.
  await requiredUntil("the Typst compiler diagnostic badge", () => brokenTab.eval(`return Boolean(document.querySelector('button[aria-label^="Diagnostics:"]'))`), 120000);
  await brokenTab.eval(`document.querySelector('button[aria-label^="Diagnostics:"]').click(); return true;`);
  const brokenDiagnostic = await until("the Typst source error at line 3", () => brokenTab.eval(`
    const panel = document.querySelector('[aria-label="Warnings and errors"]');
    const text = panel?.innerText || "";
    return text.includes("document.typ:3") ? text : null;
  `), 20000);
  const told = Boolean(brokenDiagnostic && /Errors?\s*\(/.test(brokenDiagnostic));
  const brokenState = told ? "" : JSON.stringify({
    diagnostic: brokenDiagnostic,
    page: await brokenTab.eval(`return document.body.innerText.slice(-700)`),
    console: brokenTab.console.slice(-4),
  });
  check("a document that does not compile reports its line 3 source diagnostic", told, brokenState.slice(0, 1100));

  /* --- 6. sharing: the key's path through the browser ---------------------- */

  // Sharing behavior that only a browser can check: a key
  // arriving in the fragment, being kept, being cleaned out of the address
  // bar, and being presented on every later request for that document.
  const shared = await deployment.publish(
    { title: "Under Review", source: "# Under Review\n\nThe draft.\n", source_format: "markdown" },
  );
  const minted = await fetch(`${BASE}/api/documents/${shared.slug}/share`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-librepaper-client": "1",
      cookie: deployment.cookie,
    },
    body: JSON.stringify({ create: { kind: "link", role: "commenter", until: "180d" } }),
  }).then((r) => r.json());
  const mintedKey = new URL(minted.created?.url ?? "", BASE).pathname.split("/").pop();
  check("the share route mints a key", Boolean(mintedKey), JSON.stringify(minted).slice(0, 120));
  // The page at a keyed URL is never kept in an HTTP cache, which sign-out
  // does not clear.
  const keyedCaching = (await fetch(new URL(minted.created.url, BASE))).headers.get("cache-control") || "";
  check("a keyed link's page is not stored", keyedCaching.includes("no-store"), keyedCaching);

  // A separately registered reviewer's browser, opening the link exactly as
  // the server minted it, key in the path.
  const reviewerHandle = "reviewer";
  const reviewerName = "Reviewer";
  const reviewerAccountId = deployment.postgres.seedRegisteredAccount({
    provider: "github",
    subject: `github:${reviewerHandle}`,
    handle: reviewerHandle,
    displayName: reviewerName,
  });
  const reviewerCookie = sessionCookie({
    dataDirectory: deployment.data,
    accountId: reviewerAccountId,
    handle: reviewerHandle,
    name: reviewerName,
  });
  const reviewerSession = {
    name: "librepaper_session",
    value: reviewerCookie.slice(reviewerCookie.indexOf("=") + 1),
    domain: "localhost",
    path: "/",
  };
  const reviewer = await openTab(new URL(minted.created.url, BASE).href, [reviewerSession], {
    ownProfile: true,
  });
  const kept = await until("the key is kept and the bar cleaned", async () => {
    const state = await reviewer.eval(`
      return {
        path: location.pathname,
        hash: location.hash,
        stored: JSON.parse(localStorage.getItem("librepaper-keys") || "{}")["${shared.slug}"] || "",
      };
    `);
    if (!state.stored) return null;
    // The document's own title, not the shell's -- the toolbar shows
    // whatever file is open (the frame's own name) rather than `doc.title`
    // once a source pane is involved, so the draft's own text is the more
    // reliable signal that this reviewer's browser is actually in.
    const frame = await reviewer.evalInFrame("return document.body.innerText", shared.slug);
    return frame?.includes("The draft.") ? state : null;
  });
  check("a link key is taken from the path and kept in this browser", kept?.stored === mintedKey);
  check(
    "the visible URL is cleaned once the key is stored",
    kept && kept.path === `/docs/${shared.slug}` && kept.hash === "",
    kept ? `path: ${kept.path} hash: ${kept.hash}` : "",
  );

  // And it is presented on the requests that follow, which is what makes the
  // role real rather than remembered.
  const asReviewer = await until("the role arrives", async () => {
    const role = await reviewer.eval(`
      const response = await fetch("/api/documents/${shared.slug}", {
        headers: { "X-LibrePaper-Key": JSON.parse(localStorage.getItem("librepaper-keys"))["${shared.slug}"] },
      });
      return (await response.json()).role;
    `);
    return role || null;
  });
  check("the key carries its role on every later request", asReviewer === "commenter", asReviewer || "");

  // Copying the link puts the key back, so a link copied here is the link
  // that was shared.
  const copied = await reviewer.eval(`
    const keys = JSON.parse(localStorage.getItem("librepaper-keys"));
    return location.origin + "/docs/${shared.slug}/" + encodeURIComponent(keys["${shared.slug}"]);
  `);
  check("the copied link carries the key back", copied.endsWith(`/${mintedKey}`));

  /* --- 7. an HTML document is served to its reader's frame, and to no one else */

  // Reading takes a credential now, and the documents origin holds none: no
  // sign-in, no link key. It serves a document's bytes only to a frame whose
  // URL carries the short-lived token the reader fetched over the channel
  // that does carry an identity. So a bare fetch gets the empty shell, and
  // the owner's frame gets the page content while authored scripts stay
  // disabled.
  const secretPage =
    '<!doctype html><html><head><title>Private Draft</title></head><body>' +
    '<h1>Private Draft</h1><p id="p">the private text</p>' +
    // A mark on the body makes script execution directly observable.
    '<script>document.body.dataset.ran = "yes"<\/script></body></html>';
  const secret = await deployment.publish(
    { title: "Private Draft", source: secretPage, source_format: "html" },
  );

  // fetch() refuses to send a caller-set Host header (it is on the Fetch
  // spec's forbidden list, and undici drops it silently), which is exactly
  // the header this request needs to reach the documents origin -- so this
  // one goes over node:http instead.
  const bare = await new Promise((resolve) => {
    const request = http.request(
      { hostname: "localhost", port: PORT, path: `/raw/${secret.slug}/`, headers: { host: `docs.localhost:${PORT}` } },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve(body));
      },
    );
    request.on("error", () => resolve(""));
    request.end();
  });
  check(
    "the documents origin serves no document's text to a frame with no token",
    !bare.includes("the private text"),
    bare.slice(0, 80),
  );
  check("the empty shell still carries the frame script", bare.includes("frame.js"), bare.slice(0, 80));

  const ownerOfSecret = await openTab(`${BASE}/docs/${secret.slug}`, [
    SESSION,
  ]);
  const shown = await until("the document is served into the owner's frame", async () =>
    (await ownerOfSecret.evalInFrame("return document.body.innerText", secret.slug))?.includes(
      "the private text",
    ),
  );
  check(
    "a document is served into its reader's frame with a token",
    shown,
    shown ? "" : `console: ${ownerOfSecret.console.slice(-3).join(" | ")}`,
  );
  const scripted = await ownerOfSecret.evalInFrame("return document.body.dataset.ran", secret.slug);
  check("the served document's own scripts stay disabled", scripted !== "yes", scripted || "not run");

  // A stranger gets what a deleted document gets, and is told the one useful
  // thing: that signing in might help.
  const stranger = await openTab(`${BASE}/docs/${secret.slug}`, [], { ownProfile: true });
  const refused = await until("the stranger is refused", async () => {
    const text = await stranger.eval(`return document.body.innerText`);
    return text.includes("not found") ? text : null;
  });
  check("a document with no link tells a stranger nothing", Boolean(refused), (refused || "").slice(0, 90));

  /* ------------------------------------------------------- the directory */

  // A document is a directory, and the whole point of that is this: a file
  // that imports another one renders. Until now the browser's file map stayed
  // empty, so a typst document with an `#import` compiled on its author's
  // laptop and nowhere else -- and since readers render for themselves, the
  // reader got the error too.
  const paper = await deployment.publish(
    {
      title: "A Modular Paper",
      source: "= A Modular Paper\n\nThe opening paragraph.\n",
      source_format: "typst",
    },
  );
  const author = await openTab(`${BASE}/docs/${paper.slug}`, [
    SESSION,
  ]);
  await requiredUntil("the paper is open", async () =>
    (await author.eval(`return document.body.innerText`)).includes("A Modular Paper"),
  );
  // The new document opens with its source pane mounted; do not toggle the
  // Source view, which would hide the editor this scenario needs.
  await requiredUntil("the editor is mounted", async () =>
    Boolean(await author.eval(`return Boolean(document.querySelector(".cm-content"))`)),
  );
  // The View menu defaults Typst to flow HTML; select PDF before checking the
  // paged frame and its rendered text.
  await selectPdf(author, paper.slug);

  // The file list is there, with the one file this document has.
  const listed = await until("the file list is drawn", async () =>
    author.eval(`
      const names = [...document.querySelectorAll(".explorer-name")].map((b) => b.textContent.trim());
      return names.length ? names : null;
    `),
  );
  check(
    "a document of one file still shows its directory",
    listed?.length === 1 && listed[0] === "document.typ",
    JSON.stringify(listed),
  );

  // Add a second file, and write a function in it.
  await author.eval(`
    const button = document.querySelector('button[aria-label="New file"]');
    if (!button) throw new Error("no New file control");
    button.click();
    return true;
  `);
  await requiredUntil("the new-file name field", () => author.eval(`return Boolean(document.querySelector("#new-project-entry"))`));
  await author.eval(`
    const field = document.querySelector("#new-project-entry");
    if (!field) throw new Error("no new-file name field");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(field, "lib.typ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  `);
  const two = await until("the second file appears", async () =>
    author.eval(`
      const names = [...document.querySelectorAll(".explorer-name")].map((b) => b.textContent.trim());
      return names.length === 2 ? names : null;
    `),
  );
  check("a file can be added to the directory", Boolean(two), JSON.stringify(two));

  await setText(author, '#let greeting = "from the library"\n');
  await wait(300);

  // Import it from the document's first file, document.typ. Choosing a name
  // in the list is what opens it, exactly as a person would.
  await requiredUntil("the document.typ row", () => author.eval(`return Boolean(document.querySelector('.explorer-row[data-tip="document.typ"]'))`));
  await author.eval(`
    document.querySelector('.explorer-row[data-tip="document.typ"]').click();
    return true;
  `);
  await wait(300);
  await setText(author, '#import "lib.typ": greeting\n\n= A Modular Paper\n\n#greeting\n');

  const imported = await until(
    "the import renders",
    async () => (await author.pdfText(paper.slug))?.includes("from the library"),
    20000,
  );
  check("a typst document imports a file beside it and renders", imported);

  // An error in the imported file is an error in *that* file, and choosing it
  // opens the file it is in rather than pointing at a line of document.typ.
  await requiredUntil("the imported file row", () => author.eval(`return Boolean(document.querySelector('.explorer-row[data-tip="lib.typ"]'))`));
  await author.eval(`
    document.querySelector('.explorer-row[data-tip="lib.typ"]').click();
    return true;
  `);
  await wait(300);
  await setText(author, "#let greeting = undefined_name\n");
  const importDiagnosticButton = await until("the imported-file diagnostic badge", async () =>
    author.eval(`
      const label = document.querySelector('button[aria-label^="Diagnostics:"]')?.getAttribute("aria-label") || "";
      return /\\berror\\b/i.test(label) ? label : null;
    `),
    20000,
  );
  if (importDiagnosticButton) {
    await author.eval(`document.querySelector('button[aria-label^="Diagnostics:"]').click(); return true;`);
  }
  const importDiagnostic = await until("the imported-file source error", async () => author.eval(`
    const panel = document.querySelector('[aria-label="Warnings and errors"]');
    const text = panel?.innerText || "";
    return /Errors?\\s*\\(/.test(text) && text.includes("lib.typ") && text.includes("undefined_name") ? text : null;
  `), 20000);
  check(
    "an imported-file error identifies lib.typ and undefined_name",
    Boolean(importDiagnostic),
    importDiagnostic?.slice(0, 600) || importDiagnosticButton || "no accessible diagnostics badge",
  );
  await author.eval(`document.querySelector('button[aria-label="Files"]')?.click(); return true;`);
  await requiredUntil("the Files panel after diagnostics", () =>
    author.eval(`return Boolean(document.querySelector('.explorer-row[data-tip="lib.typ"]'))`),
  );

  // Renaming keeps the words: the name moves and the text stays where it is.
  // A double-click on the row starts the rename, the way a person does it --
  // there is no per-row button any more, only a context menu and this.
  await author.eval(`
    const row = document.querySelector('.explorer-row[data-tip="lib.typ"]');
    if (!row) throw new Error("no lib.typ row to rename");
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    return true;
  `);
  await requiredUntil("the rename field", () => author.eval(`return Boolean(document.querySelector('input.name[aria-label^="Rename"]'))`));
  await author.eval(`
    const field = document.querySelector('input.name[aria-label^="Rename"]');
    if (!field) throw new Error("no rename field");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(field, "helpers.typ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  `);
  const renamed = await until("the rename lands", async () =>
    author.eval(`
      const names = [...document.querySelectorAll(".explorer-name")].map((b) => b.textContent.trim());
      return names.includes("helpers.typ") ? names : null;
    `),
  );
  check("a file can be renamed", Boolean(renamed), JSON.stringify(renamed));
  const stillThere = await author.eval(`
    return document.querySelector(".cm-content")?.innerText || "";
  `);
  check(
    "a rename keeps the words and the editor stays bound to them",
    stillThere.includes("undefined_name"),
    stillThere.slice(0, 60),
  );

  /* ---------------------------------------------------------- the figures */

  // A figure is the half of a directory a paper's bytes actually live in. The
  // bytes never enter the shared document: they go to the store under their
  // own digest, and what travels between browsers is a name and that digest.
  //
  // Driven through the control a person uses -- the file chooser in the file
  // list, handed a real file the way a person hands it one -- rather than by
  // calling the upload route, because the route is already covered by the
  // Rust tests and what is not covered is the path from a chooser to a page.
  const png = join(data, "one.png");
  writeFileSync(
    png,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );

  const illustrated = await deployment.publish(
    {
      title: "A Paper With A Figure",
      source: "# A Paper With A Figure\n\n![the plot](one.png)\n",
      source_format: "markdown",
    },
  );
  const illustrator = await openTab(`${BASE}/docs/${illustrated.slug}`, [
    SESSION,
  ]);
  await requiredUntil("the illustrated paper opens", async () =>
    (await illustrator.eval(`return document.body.innerText`)).includes("A Paper With A Figure"),
  );
  await requiredUntil("the editor is mounted", async () =>
    Boolean(await illustrator.eval(`return Boolean(document.querySelector(".cm-content"))`)),
  );

  // Hand the chooser a file, which is what a person does.
  await illustrator.send("DOM.enable");
  await requiredUntil("the upload chooser", () => illustrator.eval(`return Boolean(document.querySelector(".filelist .chooser"))`));
  const { root: pageRoot } = await illustrator.send("DOM.getDocument");
  const { nodeId } = await illustrator.send("DOM.querySelector", {
    nodeId: pageRoot.nodeId,
    selector: ".filelist .chooser",
  });
  await illustrator.send("DOM.setFileInputFiles", { nodeId, files: [png] });

  const inTheList = await until("the figure joins the directory", async () =>
    illustrator.eval(`
      const names = [...document.querySelectorAll(".explorer-name")].map((b) => b.textContent.trim());
      return names.includes("one.png") ? names : null;
    `),
  );
  check("a figure chosen from a disk joins the directory", Boolean(inTheList), JSON.stringify(inTheList));

  // It reaches the page as a URL made in this browser, never as the route it
  // came from: a rendered page must not carry a credential. A raster figure is
  // sent to the preview frame once as bytes, and the frame shows it from a blob
  // URL of its own, marked with the figure's digest. A page drawn before the
  // upload landed still names the figure by path, so the check waits for the
  // render that has it.
  let lastDrawn = null;
  const drawn = await until("the figure reaches the rendered page", async () => {
    lastDrawn = await illustrator.evalInFrame(
      `const img = document.querySelector("img"); return img ? img.src : null`,
      illustrated.slug,
    );
    const local = typeof lastDrawn === "string"
      && (lastDrawn.startsWith("data:") || (lastDrawn.startsWith("blob:") && lastDrawn.includes("#librepaper-asset=")))
      && !lastDrawn.includes("/api/documents/");
    return local ? lastDrawn : null;
  }, 20000);
  check(
    "a markdown figure is shown from a URL made in this browser",
    Boolean(drawn),
    String(drawn || lastDrawn).slice(0, 60),
  );
  // The bytes reached the store, under the digest of themselves: the URL the
  // page fetched is the digest, and what comes back from it is the PNG that
  // went in.
  // The document's own asset route, not the shell's bundle -- both live under
  // a path containing "/assets/", and matching the loose one made this check
  // pass against a JavaScript chunk.
  const figureRoute = `/api/documents/${illustrated.slug}/assets/`;
  // The page first asks the same route for a direct link (`<digest>/link`),
  // which is JSON, so the request wanted is the one that ends at the digest.
  const asked = await requiredUntil("the figure is fetched", async () =>
    illustrator.requests.find((url) => url.includes(figureRoute) && /\/assets\/[0-9a-f]{64}$/.test(url)),
  );
  const stored = await fetch(asked, {
    headers: { "x-librepaper-client": "1", cookie: deployment.cookie },
  });
  const back = Buffer.from(await stored.arrayBuffer());
  check(
    "the figure in the store is the file that was chosen",
    stored.status === 200 && back.equals(readFileSync(png)),
    `${stored.status}, ${back.length} bytes`,
  );

  // Fetched once. The URL carries the digest of the bytes, so a second render
  // reads them from this browser rather than from the network.
  const before = illustrator.requests.filter((url) => url.includes(figureRoute)).length;
  await appendText(illustrator, "\n\nAnother sentence, forcing a re-render.\n");
  await wait(1200);
  const after = illustrator.requests.filter((url) => url.includes(figureRoute)).length;
  check(
    "a figure already fetched is not fetched again on the next render",
    after === before && before >= 1,
    `${before} then ${after}`,
  );

  /* ------------------------------------------------------------- the zip */

  // The whole directory, as a zip, built in this browser from what it already
  // holds: the texts are in the shared document and the figures were fetched
  // to render them, so there is no route to ask and nothing assembled twice.
  //
  // Driven through the control a person uses, and then read back by something
  // that is not the code that wrote it -- which is the only way to find out
  // whether what was produced is a zip or merely bytes that we believe are.
  await illustrator.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: data,
  });
  await illustrator.eval(`
    const button = document.querySelector('.filelist button[aria-label^="Download"]');
    if (!button) throw new Error("no Download control");
    button.click();
    return true;
  `);
  const written = await until("the zip is written", async () => {
    const names = readdirSync(data).filter((name) => name.endsWith(".zip"));
    return names.length ? names[0] : null;
  });
  check("Download writes a zip of the directory", Boolean(written), String(written));
  if (written) {
    const bytes = readFileSync(join(data, written));
    const tail = bytes.subarray(bytes.length - 22);
    const asText = bytes.toString("latin1");
    check(
      "the zip is a zip, and holds every file of the document",
      tail.readUInt32LE(0) === 0x06054b50 &&
        asText.includes("document.md") &&
        asText.includes("one.png"),
      `${bytes.length} bytes`,
    );
  }

  /* ---------------------------------------------------------- vim keys ---- */

  // The setting is this browser's own, in localStorage rather than clicked,
  // because that is how a real visit finds it: already set from last time.
  const vimDoc = await deployment.publish({ title: "Vim Keys", source: "start\n", source_format: "markdown" });
  const vimTab = await openTab(`${BASE}/docs/${vimDoc.slug}`, [
    SESSION,
  ]);
  await requiredUntil("the vim document's editor is mounted", async () =>
    Boolean(await vimTab.eval(`return Boolean(document.querySelector(".cm-content"))`)),
  );
  await vimTab.eval(`localStorage.setItem("librepaper-keymap", JSON.stringify("vim")); return true;`);
  await reloadPage(vimTab, "Vim preference");
  await requiredUntil("Vim's status panel is drawn", async () =>
    Boolean(await vimTab.eval(`return Boolean(document.querySelector(".cm-vim-panel"))`)),
  );

  // `ihello<Esc>`: insert mode, typed, and back to normal.
  await vimKeys(vimTab, "ihello<Esc>");
  const typedHello = await until("hello is typed", async () =>
    (await vimTab.eval(`return document.querySelector(".cm-content").innerText`))?.includes("hello"),
  );
  check("Vim's insert mode types into the document", Boolean(typedHello));

  // `dd`: the line, gone.
  await vimKeys(vimTab, "dd");
  const emptied = await until("dd empties the line", async () =>
    (await vimTab.eval(`return document.querySelector(".cm-content").innerText`))?.includes("hello")
      ? null
      : true,
  );
  check("Vim's dd deletes the line", Boolean(emptied));

  // `u`: the same undo `Mod-z` uses, so the line comes back.
  await vimKeys(vimTab, "u");
  const undone = await until("u undoes the delete", async () =>
    (await vimTab.eval(`return document.querySelector(".cm-content").innerText`))?.includes("hello"),
  );
  check(
    "Vim's u undoes through CodeMirror's own history",
    Boolean(undone),
    undone ? "" : `content: ${JSON.stringify(await vimTab.eval('return document.querySelector(".cm-content").innerText'))} (expected "hello" back; undo appears to have reverted past the delete into the insert as well)`,
  );

  // `:q<Enter>`: the source pane closes, to the document alone.
  await vimKeys(vimTab, ":q<Enter>");
  const closed = await until("the source pane closes", async () =>
    (await vimTab.eval(`return getComputedStyle(document.querySelector(".editorpane")).display === "none"`))
      ? true
      : null,
  );
  check("Vim's :q closes the source pane", Boolean(closed));

  // Back to editing, and Vim off: `j` is a letter again, not a motion.
  await vimTab.eval(`
    const button = document.querySelector('.layout-picker button[data-layout="source"]');
    if (!button) throw new Error("no Editor layout control");
    button.click();
    return true;
  `);
  await requiredUntil("the source pane reopens", async () =>
    Boolean(await vimTab.eval(`return Boolean(document.querySelector(".cm-content"))`)),
  );
  await vimTab.eval(`localStorage.setItem("librepaper-keymap", JSON.stringify("default")); return true;`);
  await reloadPage(vimTab, "default keymap");
  await requiredUntil("the editor remounts with the keys turned off", async () =>
    Boolean(await vimTab.eval(`return Boolean(document.querySelector(".cm-content"))`)),
  );
  // Give the freshly mounted editor a moment to finish wiring its listeners
  // before the next key arrives.
  await wait(200);
  const noPanel = await vimTab.eval(`return Boolean(document.querySelector(".cm-vim-panel"))`);
  check("turning Vim off removes its status panel", noPanel === false);

  await vimKeys(vimTab, "j");
  const typedJ = await until("j is typed rather than moving the caret", async () =>
    (await vimTab.eval(`return document.querySelector(".cm-content").innerText`))?.includes("j"),
  );
  check("with Vim off, j is a letter rather than a motion", Boolean(typedJ));
}

/* ------------------------------------------------------------------ report */

try {
  await run();
} catch (error) {
  check("the smoke test ran", false, String(error).slice(0, 300));
  console.error(deployment.log.slice(-2000));
} finally {
  try {
    if (root) await root.protocol("Browser.close", {}, undefined, 2000);
  } catch {}
  try {
    socket?.close();
  } catch {}
  try {
    await stopBrowserProcess(chrome);
  } catch (error) {
    check("the test browser exits", false, String(error));
  }
  // Chromium can still be releasing file handles in its profile directory a
  // moment after the process is asked to exit; one retry after a further
  // pause covers that without masking a real cleanup failure.
  try {
    await deployment.stop();
  } catch {
    await wait(1000);
    await deployment.stop();
  }
}

for (const { what, ok, detail } of results) {
  console.log(`browser: ${ok ? "ok  " : "FAIL"}  ${what}${detail ? ` -- ${detail}` : ""}`);
}
if (failures) {
  console.error(`browser: ${failures} of ${results.length} checks failed`);
  process.exit(1);
}
console.log(`browser: ${results.length} checks passed in a real browser`);
