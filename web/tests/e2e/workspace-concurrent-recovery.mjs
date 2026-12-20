import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { deploymentBinary, sessionCookie, startDeployment, until } from "../helpers/deployment.mjs";
import { disconnectRoom, installRoomOutage, restoreRoom } from "../helpers/room-outage.mjs";

function readPrefix() {
  const path = process.env.LIBREPAPER_E2E_PREFIX_FILE;
  if (!path) return "";
  try {
    return readFileSync(path, "utf8").replace(/\r\n?/g, "\n").trimEnd() + "\n\n";
  } catch {
    throw new Error("Could not read the concurrent recovery Markdown prefix");
  }
}

const prefix = readPrefix();
const shared = "Shared recovery paragraph.";
const ownerParagraph = "Owner recovery paragraph.";
const peerParagraph = "Peer recovery paragraph.";
const body = [
  "# Concurrent recovery",
  "",
  shared,
  "",
  ownerParagraph,
  "",
  peerParagraph,
  "",
  "This paragraph stays untouched.",
  "",
].join("\n");
const original = prefix + body;

const ownerShared = " OWNER_SHARED_MARKER";
const peerShared = " PEER_SHARED_MARKER";
const ownerSeparate = " OWNER_SEPARATE_MARKER";
const peerSeparate = " PEER_SEPARATE_MARKER";
const markers = [ownerShared, peerShared, ownerSeparate, peerSeparate];
const expected = (sharedInsertion, ownerInsertion = "", peerInsertion = "") =>
  prefix + body.replace(shared, shared + sharedInsertion)
    .replace(ownerParagraph, ownerParagraph + ownerInsertion)
    .replace(peerParagraph, peerParagraph + peerInsertion);
const allowed = [
  expected(ownerShared + peerShared, ownerSeparate, peerSeparate),
  expected(peerShared + ownerShared, ownerSeparate, peerSeparate),
];

const binary = process.argv[2] || deploymentBinary();
const deployment = await startDeployment({ label: "workspace_concurrent_recovery", binary });
if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || "Build librepaper first");

let browser;

async function openReader(slug, cookie) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    ignoreHTTPSErrors: true,
  });
  await context.addCookies([{
    name: "librepaper_session",
    value: cookie.slice(cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  await installRoomOutage(context);
  const page = await context.newPage();
  await page.goto(new URL(`/docs/${slug}`, deployment.browserBase).href);
  await page.locator(".cm-content").waitFor({ state: "visible" });
  return { context, page };
}

function editorText(page) {
  // Read the whole CodeMirror document, including lines outside the viewport.
  return page.locator(".cm-content").evaluate((content) => content.cmTile?.root?.view?.state.doc.toString());
}

async function appendAtParagraph(page, paragraph, marker) {
  await page.locator(".cm-content").focus();
  // The synthetic paragraphs are at the end, beyond any optional prefix.
  await page.keyboard.press("Control+End");
  await page.locator(".cm-line").and(page.getByText(paragraph, { exact: true })).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(marker);
}

async function snapshotText(slug) {
  const snapshot = await deployment.snapshot(slug);
  return Object.values(snapshot.texts || {}).find((value) => typeof value === "string");
}

function assertSource(actual, wanted, stage) {
  const counts = markers.map((marker) => (actual ?? "").split(marker).length - 1);
  assert.ok(actual === wanted, `${stage} source mismatch (marker counts ${counts.join(", ")})`);
}

async function main() {
  browser = await chromium.launch({
    executablePath: requireChromiumExecutable(),
    headless: true,
    args: ["--no-sandbox"],
  });
  const { slug } = await deployment.publish({
    title: "Concurrent recovery",
    source_format: "markdown",
    source: original,
  });
  const handle = "concurrent-recovery-peer";
  const name = "Concurrent Recovery Peer";
  const accountId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: `github:${handle}`, handle, displayName: name,
  });
  deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
  const peerCookie = sessionCookie({ dataDirectory: deployment.data, accountId, handle, name });
  const owner = await openReader(slug, deployment.cookie);
  const peer = await openReader(slug, peerCookie);
  const clients = [owner, peer];
  for (const { page } of clients) {
    await until("initial editor source and room connection", async () =>
      (await editorText(page)) === original
      && await page.evaluate(() => window.roomSocket?.readyState === WebSocket.OPEN));
  }

  await Promise.all(clients.map(({ page }) => disconnectRoom(page)));
  await Promise.all(clients.map(({ page }) =>
    page.locator("nav .presence .presence-offline").waitFor({ state: "visible" })));
  await appendAtParagraph(owner.page, shared, ownerShared);
  await appendAtParagraph(peer.page, shared, peerShared);
  await appendAtParagraph(owner.page, ownerParagraph, ownerSeparate);
  await appendAtParagraph(peer.page, peerParagraph, peerSeparate);
  assertSource(await editorText(owner.page), expected(ownerShared, ownerSeparate), "Offline owner");
  assertSource(await editorText(peer.page), expected(peerShared, "", peerSeparate), "Offline peer");
  assertSource(await snapshotText(slug), original, "Offline server");

  await Promise.all(clients.map(({ page }) => restoreRoom(page)));
  const converged = await until("both editors and server contain the same exact permitted source", async () => {
    const [first, second, durable] = await Promise.all([
      editorText(owner.page), editorText(peer.page), snapshotText(slug),
    ]);
    return allowed.includes(durable) && first === durable && second === durable && durable;
  }, 60000);

  await Promise.all(clients.map(({ context }) => context.close()));
  await deployment.restart();
  assertSource(await snapshotText(slug), converged, "Restarted server");
  const fresh = await openReader(slug, deployment.cookie);
  await until("fresh Reader loads the exact recovered source", async () =>
    (await editorText(fresh.page)) === converged);
  console.log("workspace concurrent recovery e2e: both editors converged and a fresh Reader loaded the recovered source after restart");
}

try {
  await main();
} finally {
  try {
    await browser?.close();
  } finally {
    await deployment.stop();
  }
}
