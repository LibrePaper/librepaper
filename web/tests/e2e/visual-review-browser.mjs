// Real Reader Visual review workflow across the four supported source formats.
// Requires a built server binary, Chromium, a disposable PostgreSQL URL, and
// the local LaTeX mirror (or MIRROR pointing at it).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";
import { checkReaderReview } from "../../../tools/pm/reader-review.mjs";
import { checkReaderTracking } from "../../../tools/pm/reader-tracking.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const binary = process.argv[2] || deploymentBinary();
const mirrorInput = process.argv[3] || process.env.MIRROR || join(root, "../wasm-latex/mirror");
let mirror = null;
let deployment = null;
let browser = null;

function sourceFor(format) {
  if (format === "latex") return String.raw`\documentclass{article}
\begin{document}
\section{Review}

The first paragraph.

A second paragraph.
\end{document}
`;
  if (format === "typst") return "= Review\n\nThe first paragraph.\n\nA second paragraph.\n";
  if (format === "quarto") return "---\ntitle: Visual review\nformat: html\n---\n\n# Review\n\nThe first paragraph.\n\nA second paragraph.\n";
  return "# Review\n\nThe first paragraph.\n\nA second paragraph.\n";
}

try {
  const mirrorUrl = /^https:\/\//i.test(mirrorInput)
    ? mirrorInput.replace(/\/?$/, "/")
    : (mirror = await ephemeralMirror(mirrorInput)).latexUrl;
  const assetMirror = new URL("../../", mirrorUrl).href;
  deployment = await startDeployment({
    label: "visual_review_browser",
    binary,
    handle: "visual-reviewer",
    name: "Visual Reviewer",
    advanced: `[assets]\nmirror = ${JSON.stringify(assetMirror)}\n`,
  });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);

  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, ignoreHTTPSErrors: true });
  await context.addInitScript(() => localStorage.setItem("librepaper-editor-visual", "true"));
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const wasmDirectory = join(root, "web/wasm");
  await page.route("**/*.wasm", async route => {
    const name = basename(new URL(route.request().url()).pathname);
    const file = join(wasmDirectory, name);
    if (!existsSync(file)) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: "application/wasm",
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(file),
    });
  });

  async function snapshot(slug) {
    const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
      headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
    });
    const body = await response.json();
    assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
    return body.texts || {};
  }

  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const document = await deployment.publish({ title: `Visual review ${format}`, source_format: format, source: sourceFor(format) });
    await page.goto(new URL(`/docs/${document.slug}`, deployment.browserBase).href);
    await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible", timeout: 60000 });
    const edited = await checkReaderReview(page, format);
    await until(`${format} edit persisted`, async () =>
      Object.values(await snapshot(document.slug)).some(text => text.includes(edited)), 60000);
    const texts = await snapshot(document.slug);
    assert.ok(Object.values(texts).some(text => text.includes("The first paragraph.")));
    assert.ok(Object.values(texts).some(text => text.includes(edited)));
    await checkReaderTracking(page, format);
    console.log(format, "review, tracking and preview passed");
  }

  assert.deepEqual(errors, [], "Reader reports no uncaught page errors");
  await context.close();
} finally {
  await browser?.close();
  await deployment?.stop();
  if (mirror?.server) await new Promise(resolveClose => mirror.server.close(resolveClose));
  if (mirror?.tls) await import("node:fs/promises").then(({ rm }) => rm(mirror.tls, { recursive: true, force: true }));
}
