import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";
// Revoking an editor link while its browser has unsent work keeps that work
// local and removes the source editor once the browser learns access ended.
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
  const project = await deployment.publish({ title: "Offline revocation", source_format: "markdown", source: "# Offline revocation\n\nOriginal text.\n" });
  const shareResponse = await fetch(new URL(`/api/documents/${project.slug}/share`, deployment.base), {
    method: "POST",
    headers: { "content-type": "application/json", cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: JSON.stringify({ create: { kind: "link", role: "editor", name: "Offline editor", until: "1d" } }),
  });
  const shared = await shareResponse.json();
  assert.ok(shareResponse.ok, `mint editor link: ${shareResponse.status} ${JSON.stringify(shared)}`);
  const editorUrlValue = new URL(shared.created.url, deployment.browserBase);
  const editorUrl = new URL(editorUrlValue.pathname + editorUrlValue.search + editorUrlValue.hash, deployment.browserBase).href;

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
  const peer = await context.newPage();
  peer.setDefaultTimeout(20000);
  await peer.goto(editorUrl);
  const editor = peer.locator(".cm-content");
  await editor.waitFor({ state: "visible", timeout: 60000 });

  let updates = 0;
  peer.on("websocket", socket => socket.on("framesent", ({ payload }) => {
    if (typeof payload === "string" && payload.includes('"doc-update')) updates++;
  }));
  await disconnectRoom(peer);
  await peer.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });

  const originalTexts = await snapshot(project.slug);
  const original = originalTexts.find((text) => text.includes("Original text."));
  assert.ok(original, "owner snapshot contains original source");
  const pending = original.replace("Original text.", "Original text. Pending revoked edit.");
  await editor.click();
  await peer.keyboard.press("Control+A");
  await peer.keyboard.type(pending);
  await until("pending edit visible", async () => (await editor.locator(".cm-line").allTextContents()).join("\n").includes("Pending revoked edit."));
  await peer.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

  const revokeResponse = await fetch(new URL(`/api/documents/${project.slug}/share`, deployment.base), {
    method: "POST",
    headers: { "content-type": "application/json", cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: JSON.stringify({ revoke: { id: shared.created.id } }),
  });
  const revoked = await revokeResponse.json();
  assert.ok(revokeResponse.ok, `revoke editor link: ${revokeResponse.status} ${JSON.stringify(revoked)}`);
  const peerMetadata = await fetch(new URL(`/api/documents/${project.slug}`, deployment.base), {
    headers: { cookie: peerCookie, "x-librepaper-client": "1", "x-librepaper-key": decodeURIComponent(editorUrlValue.pathname.split("/").pop()) },
  });
  assert.ok([401, 403, 404].includes(peerMetadata.status), `revoked peer metadata is denied: ${peerMetadata.status}`);

  // Re-enable the native endpoint; room.js retries the closed socket itself.
  await restoreRoom(peer);
  await until("server source remains unchanged", async () => {
    const texts = await snapshot(project.slug);
    return texts.includes(original) && !texts.some((text) => text.includes("Pending revoked edit."));
  }, 60000);
  await until("revoked reader removes source editor", async () => !(await peer.locator(".cm-content").count()), 60000);
  assert.equal(await peer.locator(".cm-content").count(), 0, "revoked editor link has no source editor after access denial");
  assert.equal(updates, 0, "a reconnect never sends the pending edit after revocation");
  assert.deepEqual(await snapshot(project.slug), originalTexts);
  console.log("workspace-offline-revocation: revoked peer sent no pending bytes and lost source access");
  await context.close();
}

try {
  await main();
} finally {
  await context?.close().catch(() => {});
  await browser?.close();
  await deployment?.stop?.();
}
