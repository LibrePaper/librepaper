import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";
// Exercise a signed-in Reader's real disconnect, local durability, reload,
// renderer crash, browser process crash, restart and reconnect path. Requires a built binary, Chromium and disposable PostgreSQL.
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";

const prefix = process.env.LIBREPAPER_E2E_PREFIX_FILE
  ? readFileSync(process.env.LIBREPAPER_E2E_PREFIX_FILE, "utf8").trimEnd() + "\n\n"
  : "";
const binary = process.argv[2] || deploymentBinary();
const deployment = await startDeployment({ label: "workspace_offline", binary });
if (!deployment || deployment.unavailable) {
  throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}; build it first`);
}

const original = `${prefix}# Offline reader\n\nAn initial paragraph.\n`;
const visualEdit = " Café 東京 🌱";
const firstEdit = "First edit after disconnect.";
const reloadEdit = "Second edit after reload.";
const crashEdit = "Third edit before renderer crash.";
const processCrashEdit = "Fourth edit before browser process crash.";
const pageUrl = (slug) => new URL(`/docs/${slug}`, deployment.browserBase).href;
let profile;
let context;
let page;

function textIn(snapshotBody) {
  return Object.values(snapshotBody.texts || {}).find((text) => typeof text === "string");
}

async function snapshotText(slug) {
  const snapshot = await deployment.snapshot(slug).catch(() => {
    throw new Error("Could not read workspace offline test snapshot");
  });
  return textIn(snapshot);
}

async function assertSnapshot(slug, expected, message) {
  assert.ok(await snapshotText(slug) === expected, message);
}

async function editorText() {
  // CodeMirror only renders the visible portion of a long document.
  return page.evaluate(() => document.querySelector(".cm-content")?.cmTile?.root?.view?.state.doc.toString());
}

async function append(text) {
  const editor = page.locator(".cm-content");
  await editor.waitFor({ state: "visible", timeout: 15000 });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(`${text}\n`);
  await until(`editor contains ${text}`, async () => (await editorText())?.includes(text), 10000);
}

async function requestOfflineStatus() {
  await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await page.keyboard.press("Control+s");
  const status = page.locator('[role="status"]');
  await until("offline save status", async () => {
    const content = (await status.allTextContents()).join(" ");
    return content.includes("Offline. Your latest changes are in this browser only");
  }, 15000);
}

async function waitOfflineBadgeSustained() {
  const badge = page.locator("nav .presence .presence-offline");
  await badge.waitFor({ state: "visible", timeout: 10000 });
  const label = await badge.textContent();
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(await badge.textContent(), label, "offline badge remains stable beyond the disconnect grace period");
}

async function openProfile() {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: requireChromiumExecutable(),
    headless: true,
    args: ["--no-sandbox"],
    viewport: { width: 1400, height: 900 },
    ignoreHTTPSErrors: true,
  });
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  await installRoomOutage(context);
  [page] = context.pages();
  page.setDefaultTimeout(20000);
}

async function blockRoomOnNavigation(targetPage) {
  await targetPage.addInitScript((origin) => {
    if (location.origin === origin) sessionStorage.setItem("blockRoom", "1");
  }, new URL(deployment.browserBase).origin);
}

function observeRoom(targetPage) {
  const room = { joins: [], sentUpdates: 0 };
  targetPage.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/ws/")) return;
    socket.on("framesent", ({ payload }) => {
      if (payload.toString().includes('"doc-update')) room.sentUpdates++;
    });
    socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(payload.toString());
      if ((frame.type === "doc-state" || frame.type === "doc-rows") && typeof frame.vector === "string" && frame.vector.length) room.joins.push(frame.vector);
    });
  });
  return room;
}

async function main() {
  profile = await mkdtemp(join(tmpdir(), "librepaper-workspace-offline-"));
  await openProfile();
  const project = await deployment.publish({ title: "Offline reader", source_format: "markdown", source: original }).catch(() => {
    throw new Error("Could not publish workspace offline test document");
  });
  const slug = project.slug;
  await page.goto(pageUrl(slug));
  await page.locator(".cm-content").waitFor({ state: "visible" });
  await until("cached Reader shell is ready", () => page.evaluate(`navigator.serviceWorker?.ready.then((registration) => Boolean(registration.active))`), 30000);
  await until("Reader shell is cached", () => page.evaluate(`caches.match(location.href).then(Boolean)`), 30000);
  await disconnectRoom(page);
  await waitOfflineBadgeSustained();

  const visual = page.locator('.editor-mode-picker button[data-mode="visual"]');
  await visual.click();
  const prose = page.locator(".pm-paper .ProseMirror");
  await prose.getByText("An initial paragraph.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(visualEdit);
  const editedParagraph = `An initial paragraph.${visualEdit}`;
  await prose.getByText(editedParagraph, { exact: true }).waitFor({ state: "visible" });

  await page.keyboard.press("Home");
  for (const _ of "An ") await page.keyboard.press("ArrowRight");
  for (const _ of "initial") await page.keyboard.press("Shift+ArrowRight");
  assert.deepEqual(await prose.evaluate((editor) => {
    const selection = window.getSelection();
    return {
      insideEditor: editor.contains(selection.anchorNode) && editor.contains(selection.focusNode),
      rangeCount: selection.rangeCount,
      text: selection.toString(),
    };
  }), { insideEditor: true, rangeCount: 1, text: "initial" });
  await page.keyboard.insertText("updated");
  const replacedParagraph = `An updated paragraph.${visualEdit}`;
  await prose.getByText(replacedParagraph, { exact: true }).waitFor({ state: "visible" });
  await page.locator('.editor-mode-picker button[data-mode="source"]').click();
  const expectedVisual = `${prefix}# Offline reader\n\n${replacedParagraph}\n`;
  await until("offline Visual insertion and replacement appear exactly in Source", async () => await editorText() === expectedVisual, 15000);

  await append(firstEdit);
  await requestOfflineStatus();
  const expected = `${expectedVisual}${firstEdit}\n`;
  await until("offline editor has exact source", async () => await editorText() === expected, 15000);

  await assertSnapshot(slug, original, "server still has the original source");
  await page.reload();
  await until("local source before room reconnect", async () => await editorText() === expected, 20000);
  await append(reloadEdit);
  await requestOfflineStatus();
  const expectedAfterReload = `${expected}${reloadEdit}\n`;
  await until("reloaded offline editor has exact source", async () => await editorText() === expectedAfterReload, 15000);

  await context.setOffline(true);
  await page.reload();
  await page.locator(".cm-content").waitFor({ state: "visible", timeout: 20000 });
  await until("full offline reload hydrates all edits", async () => await editorText() === expectedAfterReload, 20000);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await assertSnapshot(slug, original, "offline edits still exist only in this profile");

  await append(crashEdit);
  await requestOfflineStatus();
  const expectedAfterCrash = `${expectedAfterReload}${crashEdit}\n`;
  await until("offline editor has exact pre-crash source", async () => await editorText() === expectedAfterCrash, 15000);

  const crashedPage = page;
  const session = await context.newCDPSession(crashedPage);
  const crashed = crashedPage.waitForEvent("crash", { timeout: 60000 });
  // The renderer may disappear before it replies to the CDP command.
  void session.send("Page.crash").catch(() => {});
  await crashed;

  page = await context.newPage();
  page.setDefaultTimeout(20000);
  await blockRoomOnNavigation(page);
  await page.goto(pageUrl(slug));
  await page.locator(".cm-content").waitFor({ state: "visible" });
  await until("offline page recovers exact source after renderer crash", async () => await editorText() === expectedAfterCrash, 20000);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await assertSnapshot(slug, original, "renderer crash recovery leaves offline edits undelivered");

  await append(processCrashEdit);
  await requestOfflineStatus();
  const expectedAfterProcessCrash = `${expectedAfterCrash}${processCrashEdit}\n`;
  await until("offline editor has exact source before browser crash", async () => await editorText() === expectedAfterProcessCrash, 15000);

  const browserSession = await context.newCDPSession(page);
  const browserClosed = context.waitForEvent("close", { timeout: 60000 });
  // Browser.crash terminates the browser process and can drop the CDP reply.
  void browserSession.send("Browser.crash").catch(() => {});
  await browserClosed;
  context = undefined;
  // Chromium cannot unlink these entries on abrupt exit. This profile belongs solely to this test.
  await Promise.all(["SingletonLock", "SingletonSocket", "SingletonCookie"].map(
    (name) => rm(join(profile, name), { force: true }),
  ));

  await openProfile();
  await context.setOffline(true);
  await blockRoomOnNavigation(page);
  await page.goto(pageUrl(slug));
  await until("offline browser profile recovers exact source after process crash", async () => await editorText() === expectedAfterProcessCrash, 20000);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await assertSnapshot(slug, original, "browser crash recovery leaves offline edits undelivered");

  // Closing the persistent context exits Chromium and leaves the profile on disk.
  await context.close();
  context = undefined;
  await openProfile();
  await blockRoomOnNavigation(page);
  await page.goto(pageUrl(slug));
  await waitOfflineBadgeSustained();
  await until("browser restart hydrates all local edits", async () => await editorText() === expectedAfterProcessCrash, 20000);
  await assertSnapshot(slug, original, "relaunch leaves offline edits undelivered");

  // Restart the server while the browser is still offline. This drops its in-memory state.
  await deployment.restart();
  await assertSnapshot(slug, original, "server restart preserves only the original durable snapshot");

  // Let the room reconnect automatically without another reload.
  const reconnectedRoom = observeRoom(page);
  await restoreRoom(page);
  await until("room reconnects", () => reconnectedRoom.joins.length > 0, 30000);
  await until("exact source reaches server", async () => await snapshotText(slug) === expectedAfterProcessCrash, 30000);
  await until("reconnected editor converges exactly", async () => await editorText() === expectedAfterProcessCrash, 30000);
  await assertSnapshot(slug, expectedAfterProcessCrash, "server snapshot contains the exact recovered text");
  assert.ok(reconnectedRoom.sentUpdates > 0, "reconnect submits the recovered offline edits");

  const previous = page;
  // A fresh tab shares the profile without the offline navigation script.
  page = await context.newPage();
  page.setDefaultTimeout(20000);
  const onlineRoom = observeRoom(page);
  await previous.close();
  await page.goto(pageUrl(slug));
  await until("fresh online tab joins the room", () => onlineRoom.joins.length > 0, 30000);
  await until("fresh online tab shows exact recovered source", async () => await editorText() === expectedAfterProcessCrash, 20000);
  const vector = onlineRoom.joins.at(-1);

  const reloadedRoom = observeRoom(page);
  await page.reload();
  await until("room joins after online reload", () => reloadedRoom.joins.length > 0, 30000);
  await until("online reload retains exact recovered source", async () => await editorText() === expectedAfterProcessCrash, 20000);
  assert.ok(reloadedRoom.joins.at(-1) === vector, "online reload joins at the same document vector");
  await assertSnapshot(slug, expectedAfterProcessCrash, "online reload leaves the recovered server snapshot unchanged");
  // Close the client so it cannot resend updates after restart.
  await context.close();
  context = undefined;
  await deployment.crash();
  await deployment.restart();
  await assertSnapshot(slug, expectedAfterProcessCrash, "exact recovered text survives SIGKILL with every client closed");
  await deployment.restart();
  await assertSnapshot(slug, expectedAfterProcessCrash, "exact recovered text also survives a graceful restart");
  console.log("workspace offline e2e: disconnected edits survived reload, renderer crash, browser process crash and graceful browser restart, then converged across abrupt and graceful server restarts");
}

try {
  await main();
} finally {
  try {
    await context?.close();
  } finally {
    try {
      if (profile) await rm(profile, { recursive: true, force: true });
    } finally {
      await deployment.stop();
    }
  }
}
