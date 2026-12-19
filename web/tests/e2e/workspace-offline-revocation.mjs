import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";
// Revoking an editor link while its browser has unsent work keeps that work
// local and removes the editor once the browser learns access ended.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { deploymentBinary, sessionCookie, startDeployment, until } from "../helpers/deployment.mjs";

let deployment;
let browser;
let context;

async function snapshot(slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const body = await response.json();
  assert.ok(response.ok, `snapshot: ${response.status} ${JSON.stringify(body)}`);
  return Object.values(body.texts || {});
}

async function main() {
  const binary = process.argv[2] || deploymentBinary();
  deployment = await startDeployment({ label: "workspace_offline_revocation", binary, handle: "revocation-owner", name: "Revocation Owner" });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);
  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
  const peerId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: "github:offline-revocation-peer", handle: "offline-revocation-peer", displayName: "Offline Revocation Peer",
  });
  const peerCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: peerId, handle: "offline-revocation-peer", name: "Offline Revocation Peer",
  });
  await context.addCookies([{
    name: "librepaper_session",
    value: peerCookie.slice(peerCookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  await installRoomOutage(context);
  for (const mode of ["Source", "Visual"]) {
    await runRevocationRound(mode, peerCookie);
  }
}

async function runRevocationRound(mode, peerCookie) {
  const project = await deployment.publish({ title: `Offline revocation in ${mode}`, source_format: "markdown", source: "# Offline revocation\n\nOriginal text.\n" });
  const shareResponse = await fetch(new URL(`/api/documents/${project.slug}/share`, deployment.base), {
    method: "POST",
    headers: { "content-type": "application/json", cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: JSON.stringify({ create: { kind: "link", role: "editor", name: "Offline editor", until: "1d" } }),
  });
  const shared = await shareResponse.json();
  assert.ok(shareResponse.ok, `mint editor link: ${shareResponse.status} ${JSON.stringify(shared)}`);
  const editorUrlValue = new URL(shared.created.url, deployment.browserBase);
  const editorUrl = new URL(editorUrlValue.pathname + editorUrlValue.search + editorUrlValue.hash, deployment.browserBase).href;

  const peer = await context.newPage();
  peer.setDefaultTimeout(20000);
  let updates = 0;
  let countUpdates = false;
  peer.on("websocket", socket => socket.on("framesent", ({ payload }) => {
    if (countUpdates && payload.toString().includes('"doc-update')) updates++;
  }));
  await peer.goto(editorUrl);
  const editor = peer.locator(".cm-content");
  await editor.waitFor({ state: "visible", timeout: 60000 });

  const prose = peer.locator(".pm-paper .ProseMirror");
  if (mode === "Visual") {
    await peer.getByRole("switch", { name: "Visual mode" }).click();
    await prose.getByText("Original text.", { exact: true }).waitFor({ state: "visible", timeout: 60000 });
  }
  countUpdates = true;
  await disconnectRoom(peer);
  await peer.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });

  const originalTexts = await snapshot(project.slug);
  const original = originalTexts.find((text) => text.includes("Original text."));
  assert.ok(original, "owner snapshot contains original source");
  if (mode === "Visual") {
    await prose.getByText("Original text.", { exact: true }).click();
    await peer.keyboard.press("End");
    await peer.keyboard.insertText(" Pending revoked edit.");
    await prose.getByText("Original text. Pending revoked edit.", { exact: true }).waitFor({ state: "visible" });
  } else {
    const pending = original.replace("Original text.", "Original text. Pending revoked edit.");
    await editor.click();
    await peer.keyboard.press("Control+A");
    await peer.keyboard.type(pending);
    await until("pending edit visible", async () => (await editor.locator(".cm-line").allTextContents()).join("\n").includes("Pending revoked edit."));
  }
  // Ctrl-S reports persistence through the Source editor. Check the Visual
  // transaction reached Source, then return to Visual before revocation.
  const visual = peer.getByRole("switch", { name: "Visual mode" });
  if (mode === "Visual") {
    await visual.click();
    await editor.getByText("Original text. Pending revoked edit.", { exact: true }).waitFor({ state: "visible" });
    await editor.click();
  }
  await peer.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await peer.keyboard.press("Control+s");
  const status = peer.locator('[role="status"]');
  await until("offline save status", async () =>
    (await status.allTextContents()).join(" ").includes("Offline. Your latest changes are in this browser only"), 15000);

  if (mode === "Visual") {
    await visual.click();
    await prose.getByText("Original text. Pending revoked edit.", { exact: true }).waitFor({ state: "visible" });
  }
  const initialTimeOrigin = await peer.evaluate(() => performance.timeOrigin);
  const metadataPath = `/api/documents/${project.slug}`;
  let browserDenied = false;
  peer.on("response", (response) => {
    if (new URL(response.url()).pathname === metadataPath && [401, 403, 404].includes(response.status())) {
      browserDenied = true;
    }
  });
  const revokeResponse = await fetch(new URL(`/api/documents/${project.slug}/share`, deployment.base), {
    method: "POST",
    headers: { "content-type": "application/json", cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: JSON.stringify({ revoke: { id: shared.created.id } }),
  });
  const revoked = await revokeResponse.json();
  assert.ok(revokeResponse.ok, `revoke editor link: ${revokeResponse.status} ${JSON.stringify(revoked)}`);
  const peerMetadata = await fetch(new URL(metadataPath, deployment.base), {
    headers: { cookie: peerCookie, "x-librepaper-client": "1", "x-librepaper-key": decodeURIComponent(editorUrlValue.pathname.split("/").pop()) },
  });
  assert.ok([401, 403, 404].includes(peerMetadata.status), `revoked peer metadata is denied: ${peerMetadata.status}`);

  // Re-enable the native endpoint; room.js retries the closed socket itself.
  await restoreRoom(peer);
  await until("browser reloads after server revocation", async () =>
    browserDenied && (await peer.evaluate(() => performance.timeOrigin)) !== initialTimeOrigin, 60000);
  await peer.locator("main.reader h1.sr-only").filter({
    hasText: /^(Document not found|Sign in required|Document unavailable)$/,
  }).waitFor({ state: "attached", timeout: 60000 });
  const editable = editor.or(peer.locator('.pm-paper .ProseMirror[contenteditable="true"]'));
  await until("revocation removes both editable surfaces", async () => (await editable.count()) === 0, 60000);
  assert.equal(updates, 0, "a reconnect never sends the pending edit after revocation");
  assert.deepEqual(await snapshot(project.slug), originalTexts, "offline edit did not reach the server snapshot");
  console.log(`workspace-offline-revocation (${mode}): revoked peer sent no pending bytes and lost editor access`);
}

try {
  await main();
} finally {
  await context?.close().catch(() => {});
  await browser?.close();
  await deployment?.stop?.();
}
