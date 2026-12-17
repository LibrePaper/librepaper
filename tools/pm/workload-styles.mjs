// Usage: node tools/pm/workload-styles.mjs [--format typst] [--trials 3] [--comments 100] [--hidden-comments]
// PM-only diagnostics; every case includes the same stable comment. No timing thresholds.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { startHost } from "./comparison-host.mjs";
import { runTrial } from "./comparison-trial.mjs";
import { FORMATS, bodyFor, sourceFor } from "./performance-browser-cases.mjs";
import { requireChromiumExecutable } from "../../web/tests/helpers/browser-executable.mjs";
import { ephemeralMirror } from "../../web/tests/helpers/ephemeral-mirror.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(resolve(root, "web/package.json"));
const { chromium } = require("playwright-core");
const emit = value => process.stdout.write(JSON.stringify(value) + "\n");
let formats = FORMATS, trials = 3, comments = 1, hiddenComments = false;
for (let index = 2; index < process.argv.length;) {
  const option = process.argv[index++];
  if (option === "--hidden-comments") { hiddenComments = true; continue; }
  const value = process.argv[index++];
  if (option === "--format" && FORMATS.includes(value)) formats = [value];
  else if (option === "--trials" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) trials = Number(value);
  else if (option === "--comments" && /^[1-9]\d*$/.test(value) && Number(value) <= 1000) comments = Number(value);
  else throw new Error("Usage: workload-styles.mjs [--format FORMAT] [--trials INTEGER] [--comments INTEGER] [--hidden-comments]");
}
let host, browser, mirror;
try {
  if (process.env.MIRROR) {
    mirror = await ephemeralMirror(process.env.MIRROR);
    process.env.LATEXML_MIRROR_URL = mirror.latexUrl;
  }
  host = await startHost(root, "pm", { comment: true, comments });
  browser = await chromium.launch({ executablePath: requireChromiumExecutable(), headless: true });
  emit({ type: "metadata", benchmark: "commented-book-styles", formats, trials, comments, hiddenComments, keys: 20, warmup: 10, chromium: browser.version() });
  for (const format of formats) {
    for (const kind of ["plain", "bold", "punctuation"]) {
      let body = bodyFor("book-sized", format);
      if (kind === "bold") {
        const marked = "PERFEDITTARGETboldtail";
        const wrapper = format === "latex" ? `\\textbf{${marked}}` : format === "typst" ? `*${marked}*` : `**${marked}**`;
        body = body.replace("PERFEDITTARGET", wrapper);
      }
      if (hiddenComments && kind === "plain") body = body.replace("PERFEDITTARGET", "PERFEDITTARGETplaintail");
      if (hiddenComments) {
        const sentinel = "PM_HIDDEN_COMMENT_SENTINEL";
        const nativeComment = format === "latex" ? `% ${sentinel}\n` : format === "typst" ? `/* ${sentinel} */` : `<!-- ${sentinel} -->`;
        if (format === "markdown" || format === "quarto") {
          body += '\n\n<!-- multiline native note\n~~~\n` code ticks ``\nend native note -->';
        }
        body += `\n\nHidden prose left. ${nativeComment} Hidden prose right.`;
      }
      const source = sourceFor(format, body);
      const digest = createHash("sha256").update(source).digest("hex");
      for (let trial = 1; trial <= trials; trial++) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ...(mirror ? { ignoreHTTPSErrors: true } : {}) });
        try {
          await page.goto(host.url);
          await page.waitForFunction(() => typeof window.mountTrial === "function");
          if (hiddenComments) {
            await page.evaluate(() => {
              const mount = window.mountTrial;
              window.mountTrial = async (...args) => {
                await mount(...args);
                if (window.trialRoot().textContent.includes("PM_HIDDEN_COMMENT_SENTINEL")) throw new Error("Native comment exposed on mount");
              };
            });
          }
          const result = await runTrial(page, format, source, { validate: ({ insertedChars }) => page.evaluate(({ count, hidden }) => {
            window.assertTrialComments(count);
            if (hidden && window.trialRoot().textContent.includes("PM_HIDDEN_COMMENT_SENTINEL")) throw new Error("Native comment exposed after source edit or history operation");
          }, { count: insertedChars, hidden: hiddenComments }), ...(kind === "punctuation" ? { keyString: "a, b. " } : {}) });
          assert.equal(await page.locator('.ProseMirror [data-review-comment="comparison-stable-comment"]').textContent(), "Stable");
          assert.equal(result.undo && result.redo, true);
          if (kind === "bold") {
            assert.equal(await page.locator('.ProseMirror strong').filter({ hasText: "PERFEDITTARGET" }).count(), 1, "typed target retains bold styling");
          }
          emit({ type: "trial", format, kind, trial, sha256: digest, sourceChars: source.length, status: "ok", ...result });
        } catch (error) {
          console.error(`${format}/${kind}/trial-${trial}:`, error);
          emit({ type: "trial", format, kind, trial, sha256: digest, status: "failed" });
          process.exitCode = 1;
        } finally { await page.close(); }
      }
    }
  }
} finally {
  await browser?.close();
  await host?.close();
  if (mirror) {
    mirror.server.closeAllConnections();
    try { await new Promise(resolve => mirror.server.close(resolve)); }
    finally { rmSync(mirror.tls, { recursive: true, force: true }); }
  }
}
