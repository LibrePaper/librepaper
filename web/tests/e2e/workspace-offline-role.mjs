// Pending edits survive account grant changes and, with a previous binary, a same-profile rollback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { deploymentBinary, sessionCookie, startDeployment, until } from "../helpers/deployment.mjs";
import { readerBundleUrl } from "../helpers/reader-bundle.mjs";
import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";

let deployment;
let browser;
let context;
let scratch;
let executable;

async function snapshot(slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const body = await response.json();
  assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

function texts(snapshotBody) { return Object.values(snapshotBody.texts || {}); }

async function switchBinary(binary) {
  const next = join(scratch, "next");
  await symlink(binary, next);
  await rename(next, executable);
}

async function main() {
  const candidate = resolve(process.argv[2] || deploymentBinary());
  const previousPath = process.env.LIBREPAPER_PREVIOUS_BINARY;
  const previous = previousPath ? resolve(previousPath) : null;
  let binary = candidate;
  if (previous) {
    assert.notEqual(previous, candidate, "rollback needs a different previous binary");
    scratch = await mkdtemp(join(tmpdir(), "librepaper-offline-role-rollback-"));
    executable = join(scratch, "librepaper");
    await switchBinary(candidate);
    binary = executable;
  }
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
  await runSuggesterRound(peerId, peerCookie);
  if (previous) await runSuggesterRound(peerId, peerCookie, { previous, candidate });
}

async function assertPeerRole(slug, cookie, role, canEdit) {
  const response = await fetch(new URL(`/api/documents/${slug}`, deployment.base), {
    headers: { cookie, "x-librepaper-client": "1" },
  });
  const metadata = await response.json();
  assert.ok(response.ok, `peer metadata: ${response.status} ${JSON.stringify(metadata)}`);
  assert.equal(metadata.role, role);
  assert.equal(metadata.can_edit, canEdit);
  return metadata;
}

const permissionFigure = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const permissionFigureDigest = createHash("sha256").update(permissionFigure).digest("hex");

function uploadPermissionFigure(slug, peerCookie) {
  return fetch(new URL(`/api/documents/${slug}/assets`, deployment.base), {
    method: "PUT",
    headers: { cookie: peerCookie, "x-librepaper-client": "1", "content-type": "image/png" },
    body: permissionFigure,
  });
}

async function assertPromotedUpload(slug, peerCookie) {
  const uploaded = await uploadPermissionFigure(slug, peerCookie);
  const asset = await uploaded.json();
  assert.equal(uploaded.status, 200, `promoted account can upload the same PNG: ${JSON.stringify(asset)}`);
  assert.equal(asset.sha, permissionFigureDigest);
  assert.equal(asset.size, permissionFigure.length);
  const stored = await fetch(new URL(`/api/documents/${slug}/assets/${permissionFigureDigest}`, deployment.base), {
    headers: { cookie: peerCookie, "x-librepaper-client": "1" },
  });
  assert.equal(stored.status, 200, "the promoted editor can retrieve the upload by its digest");
  assert.deepEqual(Buffer.from(await stored.arrayBuffer()), permissionFigure);
}

async function assertRestrictedWrites(slug, peerCookie, checkpoint) {
  const request = (path, cookie, { method = "GET", body, contentType } = {}) =>
    fetch(new URL(`/api/documents/${slug}${path}`, deployment.base), {
      method, body,
      headers: { cookie, "x-librepaper-client": "1", ...(contentType ? { "content-type": contentType } : {}) },
    });
  const history = async () => {
    const response = await request("/history", deployment.cookie);
    const body = await response.json();
    assert.ok(response.ok, `read history: ${response.status} ${JSON.stringify(body)}`);
    return body;
  };
  const before = await history();
  const version = before.labels.find(label => label.sha === checkpoint);
  assert.ok(version?.frontier, "the named version has a frontier to restore");

  const upload = await uploadPermissionFigure(slug, peerCookie);
  assert.equal(upload.status, 404, `downgraded account cannot upload an asset: ${await upload.text()}`);
  const stored = await request(`/assets/${permissionFigureDigest}`, deployment.cookie);
  assert.equal(stored.status, 404, "the owner cannot retrieve the refused upload");

  const restore = await request("/restore", peerCookie, {
    method: "POST", contentType: "application/json",
    body: JSON.stringify({ sha: version.sha, expected_frontier: version.frontier }),
  });
  assert.equal(restore.status, 404, `downgraded account cannot restore a version: ${await restore.text()}`);
  const after = await history();
  assert.equal(after.head, before.head, "refused requests did not move the history head");
  assert.deepEqual(after.labels.map(label => label.sha), before.labels.map(label => label.sha),
    "refused requests did not add a history version");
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

async function runSuggesterRound(accountId, peerCookie, rollback = null) {
  const ordinary = " Pending ordinary edit.";
  const tracked = " Pending tracked edit.";
  const suggestion = " New suggestion.";
  const offlineSuggestion = " Pending suggestion.";
  const project = await deployment.publish({
    title: rollback ? "Offline editor and suggester rollback" : "Offline editor returns as suggester",
    source_format: "markdown",
    source: "# Offline role downgrade\n\nOrdinary line.\n\nTracked line.\n\nSuggestion line.\n\nDeferred line.\n",
  });
  const slug = project.slug;
  const named = await fetch(new URL(`/api/documents/${slug}/history/current`, deployment.base), {
    method: "PATCH",
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1", "content-type": "application/json" },
    body: JSON.stringify({ label: "Before access downgrade", request_id: randomUUID() }),
  });
  const checkpoint = await named.json();
  assert.ok(named.ok && checkpoint.sha, `name version: ${named.status} ${JSON.stringify(checkpoint)}`);
  const documentUrl = new URL(`/docs/${slug}`, deployment.browserBase).href;
  deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
  const { document_id: documentId } = await assertPeerRole(slug, peerCookie, "editor", true);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const editor = page.locator(".cm-content");
  const tracking = page.locator(".tracking-toggle input");
  const insertions = page.locator(".change-row .insertion");
  const showChanges = async (reader = page) => {
    const panel = reader.locator(".changes-panel");
    if (await panel.isVisible()) return;
    await reader.locator('button[aria-label="Changes"], button[data-tip="Changes"]').first().click();
    await panel.waitFor({ state: "visible" });
  };
  const expectedRecords = [tracked, suggestion, offlineSuggestion].map(text => text.trim()).sort();
  const trackedRecords = async (reader) => (await reader.locator(".change-row .insertion ins").allTextContents())
    .map(text => text.trim()).sort();
  const append = async (line, text) => {
    const target = editor.locator(".cm-line").filter({ hasText: line });
    await target.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(text);
    await until("inserted " + text.trim(), async () => (await target.innerText()).includes(text));
  };
  const serverText = async () => texts(await snapshot(slug)).find(text => text.includes("Ordinary line."));
  const metadata = `**/api/documents/${slug}`;
  const stateScopes = () => page.evaluate(async id => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("librepaper-offline-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const keys = await new Promise((resolve, reject) => {
        const request = database.transaction("states", "readonly").objectStore("states").getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return keys.map(key => JSON.parse(key))
        .filter(([version, origin, document]) => version === 2 && origin === location.origin && document === id)
        .map(([, , , access]) => access).sort();
    } finally {
      database.close();
    }
  }, documentId);

  try {
    await page.goto(documentUrl);
    await editor.waitFor({ state: "visible", timeout: 60000 });
    const candidateBundle = rollback && await readerBundleUrl(page);
    if (rollback) assert.ok(candidateBundle, "candidate Reader exposes its bundle URL");
    await showChanges();
    assert.equal(await tracking.isChecked(), false, "editor starts with tracking off");
    const original = await serverText();
    assert.ok(original);
    await page.route(metadata, route => route.fulfill({ status: 503 }));
    await disconnectRoom(page);
    await page.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });
    await append("Ordinary line.", ordinary);
    await page.locator(".tracking-toggle").click();
    await until("editor tracking enabled", () => tracking.isChecked());
    await append("Tracked line.", tracked);
    await insertions.filter({ hasText: tracked.trim() }).first().waitFor({ state: "visible" });
    assert.equal(await insertions.filter({ hasText: ordinary.trim() }).count(), 0);
    await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    assert.equal(await serverText(), original, "neither edit reached the server while offline");

    deployment.postgres.setDocumentGrant({ slug, accountId, role: "suggester" });
    await assertPeerRole(slug, peerCookie, "suggester", false);
    await assertRestrictedWrites(slug, peerCookie, checkpoint.sha);
    await page.unroute(metadata);
    await restoreRoom(page);
    await page.reload();
    await editor.waitFor({ state: "visible", timeout: 60000 });
    await showChanges();
    await until("suggester tracking locked on", async () => (await tracking.isDisabled()) && (await tracking.isChecked()));

    const recovery = page.getByRole("button", { name: "Download previous local source" });
    await recovery.waitFor({ state: "visible" });
    const [download] = await Promise.all([page.waitForEvent("download"), recovery.click()]);
    assert.equal(download.suggestedFilename(), `${slug}-local-source.zip`);
    const archive = await readFile(await download.path());
    // The download uses ZIP's stored entries, so the source text is verbatim.
    assert.ok(archive.includes(ordinary), "the recovery archive preserves the ordinary offline edit");
    assert.ok(archive.includes(tracked), "the recovery archive preserves the tracked offline edit");
    assert.equal(await serverText(), original, "downloading never publishes the recovered source");

    await append("Suggestion line.", suggestion);
    await insertions.filter({ hasText: suggestion.trim() }).first().waitFor({ state: "visible" });
    const suggestedText = await until("tracked suggestion reached the server", async () => {
      const source = await serverText();
      return source?.includes(suggestion) && source;
    }, 60000);
    assert.ok(!suggestedText.includes(ordinary), "the downgraded session did not replay untracked editor text");

    await page.route(metadata, route => route.fulfill({ status: 503 }));
    await disconnectRoom(page);
    await page.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });
    await append("Deferred line.", offlineSuggestion);
    await insertions.filter({ hasText: offlineSuggestion.trim() }).first().waitFor({ state: "visible" });
    await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    assert.ok(!(await serverText()).includes(offlineSuggestion), "the pending suggestion remains local during the outage");
    assert.deepEqual(await stateScopes(), ["", "suggester"], "both access scopes have a local copy");

    deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
    await assertPeerRole(slug, peerCookie, "editor", true);
    const editorRecovered = original
      .replace("Ordinary line.", "Ordinary line." + ordinary)
      .replace("Tracked line.", "Tracked line." + tracked)
      .replace("Suggestion line.", "Suggestion line." + suggestion);
    const recoveredText = editorRecovered.replace("Deferred line.", "Deferred line." + offlineSuggestion);
    if (rollback) {
      // Leave the candidate Reader offline until navigation has torn it down.
      // A same-origin HTTP response keeps the profile and lets us lift the
      // room outage without any Reader reconnecting before rollback.
      const idleUrl = new URL("/api/me", deployment.browserBase).href;
      await page.goto(idleUrl);
      await page.unroute(metadata);
      await restoreRoom(page);
      await switchBinary(rollback.previous);
      await deployment.restart();
      await assertPeerRole(slug, peerCookie, "editor", true);
      await page.goto(documentUrl);
      await editor.waitFor({ state: "visible", timeout: 60000 });
      const previousBundle = await readerBundleUrl(page);
      assert.ok(previousBundle, "previous Reader exposes its bundle URL");
      assert.notEqual(previousBundle, candidateBundle, "rollback loads the previous Reader");
      await until("previous Reader persists the pending editor edits", async () => {
        const source = await serverText();
        // A previous build with scoped recovery may also replay the pending
        // suggestion. Builds predating that mechanism leave it on disk.
        return source === editorRecovered || source === recoveredText;
      }, 60000);
      assert.deepEqual(await stateScopes(), ["", "suggester"], "rollback retains both access scopes");

      await page.goto(idleUrl);
      await switchBinary(rollback.candidate);
      await deployment.restart();
      await page.goto(documentUrl);
      await editor.waitFor({ state: "visible", timeout: 60000 });
      assert.equal(await readerBundleUrl(page), candidateBundle, "reopening restores the candidate Reader");
    } else {
      await page.unroute(metadata);
      await restoreRoom(page);
      await page.reload();
      await editor.waitFor({ state: "visible", timeout: 60000 });
    }
    await until("promotion recovers both offline edits and retains the new suggestion", async () =>
      (await editor.locator(".cm-line").allTextContents()).join("\n") === recoveredText, 60000);
    await showChanges();
    await insertions.filter({ hasText: tracked.trim() }).first().waitFor({ state: "visible" });
    await insertions.filter({ hasText: suggestion.trim() }).first().waitFor({ state: "visible" });
    await insertions.filter({ hasText: offlineSuggestion.trim() }).first().waitFor({ state: "visible" });
    assert.deepEqual(await trackedRecords(page), expectedRecords,
      "the final Reader has exactly the three expected tracked insertions");
    await until("promoted editor persists recovered source", async () => (await serverText()) === recoveredText, 60000);
    await assertPromotedUpload(slug, peerCookie);
    assert.deepEqual(await stateScopes(), ["", "suggester"], "promotion retains both access scopes");
    if (rollback) {
      // Confirm the records are in the shared document from a clean cache.
      const fresh = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
      try {
        await fresh.addCookies(await context.cookies(deployment.browserBase));
        const freshPage = await fresh.newPage();
        await freshPage.goto(documentUrl);
        await freshPage.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });
        await showChanges(freshPage);
        await freshPage.locator(".change-row .insertion ins").filter({ hasText: offlineSuggestion.trim() }).waitFor();
        assert.deepEqual(await trackedRecords(freshPage), expectedRecords,
          "the server has exactly the three tracked insertions without either cached copy");
      } finally {
        await fresh.close();
      }
    }
  } finally {
    await page.close();
  }
  console.log(`workspace-offline-role (${rollback ? "Suggester rollback" : "Suggester"}): recovered both offline scopes and retained all tracked records`);
}

try {
  await main();
} finally {
  try {
    await context?.close().catch(() => {});
    await browser?.close();
  } finally {
    try {
      await deployment?.stop?.();
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }
}
