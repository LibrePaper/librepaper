// node tools/compiler-visual/artifact-reader.mjs [binary built with LP_COMPILER_VISUAL]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { chromium } from "playwright-core";
import { deploymentBinary, startDeployment, until } from "../../tests/helpers/deployment.mjs";

const marker = "Coastline";
const network = [];
let deployment, browser;

async function open(slug, role) {
  const context = await browser.newContext({
    viewport: { width: 1400, height: 950 }, ignoreHTTPSErrors: true, serviceWorkers: "block",
  });
  await context.addCookies([{ name: "librepaper_session", value: deployment.cookie.split("=").slice(1).join("="),
    url: deployment.browserBase }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = resolve(import.meta.dirname, "../../wasm", basename(url.pathname));
    if (file.endsWith(".wasm") && existsSync(file)) return route.fulfill({ path: file,
      contentType: "application/wasm", headers: { "access-control-allow-origin": "*" } });
    return /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/.test(url.hostname) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => console.error(role, error.message));
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.pathname !== "/api/documents/" + slug + "/render-cache") return;
    const request = response.request();
    network.push({ role, method: request.method(), status: response.status(), key: url.searchParams.get("key"),
      edited: request.postDataBuffer()?.toString().includes(marker) });
  });
  await page.addInitScript(marker => {
    window.jobs = [];
    window.Worker = class extends Worker {
      postMessage(data, ...rest) {
        if (data?.route === "markdown" && data.texts?.[data.main])
          window.jobs.push({ ms: performance.now(), edited: data.texts[data.main].includes(marker) });
        return super.postMessage(data, ...rest);
      }
    };
  }, marker);
  await page.goto(deployment.browserBase + "/docs/" + slug, { waitUntil: "domcontentloaded" });
  return page;
}

const jobs = page => page.evaluate(() => window.jobs);
try {
  process.env.LP_RENDER_CACHE = "1";
  deployment = await startDeployment({ label: "artifact_reader", binary: process.argv[2] || deploymentBinary() });
  if (!deployment?.browserBase) throw Error(deployment?.unavailable || "Missing test binary");
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
  });
  const { slug } = await deployment.publish({ title: "Artifact trial", source_format: "markdown",
    source: "# Trial\n\nHello world.\n" });
  const writer = await open(slug, "writer");
  await writer.locator('.layout-picker [data-layout="source"]').click();
  const source = writer.locator('.editor-mode-picker [data-mode="source"]');
  if (await source.getAttribute("aria-pressed") !== "true") await source.click();
  await writer.locator(".cm-content .cm-line").filter({ hasText: "Hello world" }).click();
  await writer.keyboard.press("End");
  await writer.keyboard.insertText(" " + marker);
  const put = await until("successful render-cache PUT containing the hidden Preview edit", () =>
    network.find(r => r.role === "writer" && r.method === "PUT" && r.edited && r.status >= 200 && r.status < 300));
  const before = await jobs(writer);
  assert.ok(before.some(job => job.edited), "Expected a Markdown compiler job for the Source edit");
  const start = performance.now();
  await writer.locator('.editor-mode-picker [data-mode="visual"]').click();
  await writer.locator(".compiler-visual [data-editable]").filter({ hasText: marker }).first().waitFor();
  const after = await jobs(writer);
  console.log({ visualMs: performance.now() - start, before, after });
  assert.deepEqual(after, before, "Visual recompiled the published draft");

  const peer = await open(slug, "peer");
  await until("peer GET 200 for the published key", () =>
    network.some(r => r.role === "peer" && r.method === "GET" && r.key === put.key && r.status === 200));
  const preview = peer.locator('iframe[src*="/raw/"]:visible').first();
  await preview.contentFrame().getByText(marker, { exact: false }).first().waitFor();
  const peerJobs = await jobs(peer);
  console.log({ peerJobsThroughFirstPaint: peerJobs });
  assert.deepEqual(peerJobs, [], "Peer compiled locally before displaying shared Preview");
} finally {
  console.log({ network });
  await browser?.close();
  await deployment?.stop?.();
}
