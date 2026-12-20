// Exercise the build-time Visual trial policy in a signed-in Reader. The
// server binary must have been built with VITE_VISUAL_TRIAL_FORMATS=markdown,typst.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const binary = process.argv[2] || deploymentBinary();
const mirrorInput = process.env.MIRROR || join(root, "../wasm-latex/mirror");
let mirror = null;
let deployment = null;
let browser = null;

function sourceFor(format) {
  if (format === "latex") return String.raw`\documentclass{article}
\begin{document}
\section{Trial}

One editable sentence.
\end{document}
`;
  if (format === "typst") return "= Trial\n\nOne editable sentence.\n";
  if (format === "quarto") return "---\ntitle: Trial\nformat: html\n---\n\n# Trial\n\nOne editable sentence.\n";
  return "# Trial\n\nOne editable sentence.\n";
}

async function snapshot(slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const body = await response.json();
  assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
  return Object.values(body.texts || {});
}

try {
  const mirrorUrl = /^https:\/\//i.test(mirrorInput)
    ? mirrorInput.replace(/\/?$/, "/")
    : (mirror = await ephemeralMirror(mirrorInput)).latexUrl;
  const assetMirror = new URL("../../", mirrorUrl).href;
  deployment = await startDeployment({
    label: "visual_trial_browser",
    binary,
    handle: "visual-trial-reader",
    name: "Visual Trial Reader",
    advanced: `[assets]\nmirror = ${JSON.stringify(assetMirror)}\n`,
  });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);

  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, ignoreHTTPSErrors: true });
  // The legacy preference must not silently opt an included trial format in.
  await context.addInitScript(() => localStorage.setItem("librepaper-editor-visual", "true"));
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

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

  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const source = sourceFor(format);
    const project = await deployment.publish({ title: `Visual trial ${format}`, source_format: format, source });
    await page.goto(new URL(`/docs/${project.slug}`, deployment.browserBase).href);
    await page.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });

    const visual = page.locator('.editor-mode-picker button[data-mode="visual"]');
    const sourceMode = page.locator('.editor-mode-picker button[data-mode="source"]');
    const included = format === "markdown" || format === "typst";
    if (!included) {
      assert.equal(await visual.count(), 0, `${format}: excluded format has no Visual mode button`);
      assert.equal(await page.locator(".pm-paper .ProseMirror:visible").count(), 0, `${format}: opens in Source mode`);
      continue;
    }

    assert.equal(await sourceMode.getAttribute("aria-pressed"), "true", `${format}: legacy preference does not enable Visual`);
    assert.equal(await page.locator(".pm-paper .ProseMirror:visible").count(), 0, `${format}: opens in Source mode`);
    await visual.click();
    const prose = page.locator(".pm-paper .ProseMirror");
    await prose.waitFor({ state: "visible" });
    const paragraph = prose.getByText("One editable sentence.", { exact: true });
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    const edited = source.replace("One editable sentence.", "One editable sentence. More.");
    await until(`${format} Visual edit persists`, async () => (await snapshot(project.slug)).includes(edited), 30000);

    await sourceMode.click();
    await page.locator(".cm-content").waitFor({ state: "visible" });
    await until(`${format} exact native source is visible in saved snapshot`, async () => (await snapshot(project.slug)).includes(edited), 30000);
    const line = page.locator(".cm-content .cm-line").filter({ hasText: "One editable sentence. More." });
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), " More.", `${format}: native source selection is exact`);
    await page.keyboard.press("Control+z");
    await until(`${format} undo restores exact original source`, async () => (await snapshot(project.slug)).includes(source), 30000);
    assert.equal(await sourceMode.getAttribute("aria-pressed"), "true", `${format}: undo leaves Reader in Source mode`);

    await page.reload();
    await page.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });
    assert.equal(await page.locator('.editor-mode-picker button[data-mode="source"]').getAttribute("aria-pressed"), "true",
      `${format}: a reopened Reader starts in Source despite the legacy preference`);
    assert.equal(await page.locator(".pm-paper .ProseMirror:visible").count(), 0, `${format}: reopened Reader stays in Source`);
    console.log(`${format}: trial opt-in, source round trip, undo, and reopen passed`);
  }

  await context.close();
} finally {
  await browser?.close();
  await deployment?.stop();
  if (mirror?.server) await new Promise(resolveClose => mirror.server.close(resolveClose));
  if (mirror?.tls) await import("node:fs/promises").then(({ rm }) => rm(mirror.tls, { recursive: true, force: true }));
}
