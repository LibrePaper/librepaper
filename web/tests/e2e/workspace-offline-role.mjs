// A pending editor change survives a simulated metadata downgrade. This
// uses a real deployment, Chromium and IndexedDB-backed browser profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";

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
  const project = await deployment.publish({
    title: "Offline role downgrade",
    source_format: "markdown",
    source: "# Offline role downgrade\n\nOriginal text.\n",
  });
  const slug = project.slug;
  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const documentUrl = new URL(`/docs/${slug}`, deployment.browserBase).href;
  await page.goto(documentUrl);
  const editor = page.locator(".cm-content");
  await editor.waitFor({ state: "visible", timeout: 60000 });
  const initialTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  const initial = await snapshot(slug);
  const originalText = texts(initial).find((text) => text.includes("Original text."));
  assert.ok(originalText, "server snapshot contains original Markdown");

  await deployment.halt();
  await page.locator(".presence-offline").waitFor({ state: "visible", timeout: 60000 });
  const offlineEdit = originalText.replace("Original text.", "Original text. Pending offline edit.");
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(offlineEdit);
  await until("offline edit visible in editor", async () => (await editor.innerText()).includes("Pending offline edit."), 30000);
  await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

  let metadataCount = 0;
  await page.route(`**/api/documents/${slug}`, async (route) => {
    const response = await route.fetch();
    const originalMetadata = await response.json();
    metadataCount++;
    await route.fulfill({
      response,
      json: { ...originalMetadata, role: "commenter", can_edit: false, can_moderate: false, can_see_sharing: false },
    });
  });
  await deployment.restart();
  await until("automatic downgrade navigation", async () =>
    (await page.evaluate(() => performance.timeOrigin)) !== initialTimeOrigin && metadataCount >= 2, 60000);
  await page.locator("main.reader").waitFor({ state: "visible", timeout: 60000 });
  await until("commenter Reader has no source editor", async () => !(await page.locator(".cm-content").count()), 60000);
  assert.equal(await page.locator(".cm-content").count(), 0, "downgraded commenter has no editable source");
  assert.ok(texts(await snapshot(slug)).includes(originalText), "offline edit did not reach the server snapshot");
  assert.ok(!texts(await snapshot(slug)).some((text) => text.includes("Pending offline edit.")), "server never received pending offline bytes");

  await page.unroute(`**/api/documents/${slug}`);
  await page.reload();
  await page.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });
  const editorLines = () => page.locator(".cm-content .cm-line").allTextContents().then((lines) => lines.join("\n"));
  await until("recovered local offline edit", async () => (await editorLines()).includes("Pending offline edit."), 60000);
  const recovered = await editorLines();
  assert.equal(recovered, offlineEdit, "restoring editor access recovers the exact pending source");
  await until("recovered edit in server snapshot", async () => texts(await snapshot(slug)).includes(offlineEdit), 60000);
  console.log("workspace-offline-role: commenter received no pending bytes; restored editor recovered exact local edit");
}

try {
  await main();
} finally {
  await context?.close().catch(() => {});
  await browser?.close();
  await deployment?.stop?.();
}
