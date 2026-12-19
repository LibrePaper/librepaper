// A pending editor change survives a server-side account grant downgrade.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { deploymentBinary, sessionCookie, startDeployment, until } from "../helpers/deployment.mjs";
import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";

let deployment;
let browser;
let context;

async function snapshot(slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const body = await response.json();
  assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

function texts(snapshotBody) { return Object.values(snapshotBody.texts || {}); }

async function main() {
  const binary = process.argv[2] || deploymentBinary();
  deployment = await startDeployment({ label: "workspace_offline_role", binary });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);
  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
  const peerId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: "github:offline-role-peer", handle: "offline-role-peer", displayName: "Offline Role Peer",
  });
  const peerCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: peerId, handle: "offline-role-peer", name: "Offline Role Peer",
  });
  await context.addCookies([{
    name: "librepaper_session",
    value: peerCookie.slice(peerCookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  await installRoomOutage(context);
  await runDowngradeRound("Source", peerId, peerCookie);
  await runDowngradeRound("Visual", peerId, peerCookie);
}

async function assertPeerRole(slug, cookie, role, canEdit) {
  const response = await fetch(new URL(`/api/documents/${slug}`, deployment.base), {
    headers: { cookie, "x-librepaper-client": "1" },
  });
  const metadata = await response.json();
  assert.ok(response.ok, `peer metadata: ${response.status} ${JSON.stringify(metadata)}`);
  assert.equal(metadata.role, role);
  assert.equal(metadata.can_edit, canEdit);
}

async function runDowngradeRound(mode, accountId, peerCookie) {
  const project = await deployment.publish({
    title: `Offline role downgrade in ${mode}`,
    source_format: "markdown",
    source: "# Offline role downgrade\n\nOriginal text.\n",
  });
  const slug = project.slug;
  // The share API changes link metadata or rotates keys. Seed the account
  // grant directly so this browser keeps the same session and document URL.
  deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
  await assertPeerRole(slug, peerCookie, "editor", true);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const documentUrl = new URL(`/docs/${slug}`, deployment.browserBase).href;
  let updates = 0;
  let countUpdates = false;
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (countUpdates && payload.toString().includes('"doc-update')) updates++;
  }));
  await page.goto(documentUrl);
  const editor = page.locator(".cm-content");
  await editor.waitFor({ state: "visible", timeout: 60000 });
  const initialTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  const initial = await snapshot(slug);
  const originalText = texts(initial).find((text) => text.includes("Original text."));
  assert.ok(originalText, "server snapshot contains original Markdown");

  const prose = page.locator(".pm-paper .ProseMirror");
  if (mode === "Visual") {
    await page.getByRole("switch", { name: "Visual mode" }).click();
    await prose.getByText("Original text.", { exact: true }).waitFor({ state: "visible" });
  }
  countUpdates = true;
  // A disconnected editor polls metadata. Keep those polls from changing
  // the page before the room is allowed to reconnect.
  const metadata = `**/api/documents/${slug}`;
  await page.route(metadata, route => route.fulfill({ status: 503 }));
  await disconnectRoom(page);
  await page.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });
  const offlineEdit = originalText.replace("Original text.", "Original text. Pending offline edit.");
  if (mode === "Visual") {
    await prose.getByText("Original text.", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" Pending offline edit.");
    await prose.getByText("Original text. Pending offline edit.", { exact: true }).waitFor({ state: "visible" });
  } else {
    await editor.click();
    await page.keyboard.press("Control+A");
    await page.keyboard.type(offlineEdit);
    await until("offline edit visible in editor", async () => (await editor.innerText()).includes("Pending offline edit."), 30000);
  }
  await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

  deployment.postgres.setDocumentGrant({ slug, accountId, role: "commenter" });
  await assertPeerRole(slug, peerCookie, "commenter", false);
  await restoreRoom(page);
  await page.unroute(metadata);
  await until("automatic downgrade navigation", async () =>
    (await page.evaluate(() => performance.timeOrigin)) !== initialTimeOrigin, 60000);
  const reader = page.locator("main.reader");
  await reader.waitFor({ state: "visible" });
  await reader.frameLocator("iframe").getByText("Original text.", { exact: true }).first().waitFor({ state: "visible", timeout: 60000 });
  const editable = editor.or(page.locator('.pm-paper .ProseMirror[contenteditable="true"]'));
  assert.equal(await editable.count(), 0, "commenter Reader has no editable Source or Visual editor");
  assert.deepEqual(texts(await snapshot(slug)).sort(), texts(initial).sort(), "offline edit did not reach the server snapshot");

  assert.equal(updates, 0, "the browser sends no document updates after the server downgrades the account");

  deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
  await assertPeerRole(slug, peerCookie, "editor", true);
  await page.reload();
  if (mode === "Visual") {
    const visualSwitch = page.getByRole("switch", { name: "Visual mode" });
    await visualSwitch.waitFor({ state: "visible", timeout: 60000 });
    if ((await visualSwitch.getAttribute("aria-checked")) === "false") await visualSwitch.click();
    await prose.getByText("Original text. Pending offline edit.", { exact: true }).waitFor({ state: "visible", timeout: 60000 });
    await visualSwitch.click();
  }
  await page.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });
  const editorLines = () => page.locator(".cm-content .cm-line").allTextContents().then((lines) => lines.join("\n"));
  await until("recovered local offline edit", async () => (await editorLines()).includes("Pending offline edit."), 60000);
  const recovered = await editorLines();
  assert.equal(recovered, offlineEdit, "restoring editor access recovers the exact pending source");
  await until("recovered edit in server snapshot", async () => texts(await snapshot(slug)).includes(offlineEdit), 60000);
  const expectedTexts = texts(initial).map((text) => text === originalText ? offlineEdit : text);
  assert.deepEqual(texts(await snapshot(slug)).sort(), expectedTexts.sort(), "server snapshot has exactly one copy of the recovered edit");
  await page.close();
  console.log(`workspace-offline-role (${mode}): browser sent no pending bytes during the server-side downgrade and restored editor recovered the exact local edit`);
}

try {
  await main();
} finally {
  await context?.close().catch(() => {});
  await browser?.close();
  await deployment?.stop?.();
}
