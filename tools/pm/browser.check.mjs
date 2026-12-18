import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const executable = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
const origin = process.env.PM_URL || "http://127.0.0.1:4179/";

const renderCases = {
  typst: {
    fixture: `#let finding(body) = [*Main finding.* #body]

#{ finding[The estimated effect is positive across all three specifications.] }
`,
    call: "finding[",
    unknown: "nonexistentXYZ[",
  },
  latex: {
    fixture: String.raw`\documentclass{article}
\newcommand{\finding}[1]{\textbf{Main finding.} #1}
\begin{document}
A {\bf bold word}.

\finding{The estimated effect is positive across all three specifications.}
\end{document}
`,
    call: "\\finding{",
    unknown: "\\nonexistentXYZ{",
  },
};

test("rendered source blocks keep exact edits, history, and a source fallback", async () => {
  const browser = await chromium.launch({ executablePath: executable, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(40000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const $ = selector => page.locator(selector).first();
  const source = () => $("#source-editor").inputValue();

  try {
    await page.goto(origin);
    await $("#source-toggle").click();

    for (const [format, { fixture: original, call, unknown }] of Object.entries(renderCases)) {
      await $("#format-select").selectOption(format);
      await $("#source-editor").fill(original);
      await $("#apply-source").click();
      if (format === "latex") {
        await $(".ProseMirror > p strong").click();
        await page.keyboard.type("x");
        assert((await source()).includes("{\\bf "));
        await $("[data-command=undo]").click();
        assert.equal(await source(), original);
      }
      const atom = $(".pm-raw-block");
      await atom.scrollIntoViewIfNeeded();
      await $(".pm-raw-rendered").waitFor({ state: "visible" });
      assert.match(await atom.innerText(), /Main finding\./);
      assert.doesNotMatch(await atom.innerText(), /(?:finding\[|\\finding\{)/);

      await atom.click();
      const dialog = $("dialog[open]");
      const input = dialog.locator("textarea");
      const authored = await input.inputValue();
      assert.match(authored, /finding/);
      await input.fill(authored.replace("positive", "consistent"));
      await page.keyboard.press("Control+Enter");
      await atom.locator(".pm-raw-rendered").filter({ hasText: "consistent across" }).waitFor({ state: "visible" });
      assert.equal(await source(), original.replace("positive across", "consistent across"));

      await $("[data-command=undo]").click();
      assert.equal(await source(), original);
      await page.waitForFunction(() => document.querySelector(".pm-raw-rendered")?.textContent.includes("positive"));

      const changedSource = original.replace(call, unknown);
      await $("#source-editor").fill(changedSource);
      await $("#apply-source").click();
      await page.waitForFunction(() => {
        const raw = document.querySelector(".pm-raw-block");
        return raw && raw.querySelector(".pm-raw-source")?.textContent.includes("nonexistentXYZ") && !raw.querySelector(".pm-raw-rendered");
      });
      assert.equal(await source(), changedSource);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});


test("source-applied figure widths update and undo in both formats", async () => {
  const browser = await chromium.launch({ executablePath: executable, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(40000);
  const $ = selector => page.locator(selector).first();
  const source = () => $("#source-editor").inputValue();
  const widthRatio = () => page.locator(".pm-figure img").evaluate(img => img.getBoundingClientRect().width / img.parentElement.getBoundingClientRect().width);
  try {
    await page.goto(origin);
    await $("#source-toggle").click();
    for (const format of ["latex", "typst"]) {
      await $("#format-select").selectOption(format);
      const original = await source();
      const replacement = format === "latex"
        ? original.replace("width=.78\\linewidth", "width=.40\\linewidth")
        : original.replace("width: 78%", "width: 40%");
      assert.notEqual(replacement, original);
      await $("#source-editor").fill(replacement);
      await $("#apply-source").click();
      await page.waitForFunction(() => { const img=document.querySelector(".pm-figure img"); return img?.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0; });
      assert(Math.abs(await widthRatio() - 0.4) < 0.03);
      await $("[data-command=undo]").click();
      assert.equal(await source(), original);
      assert(Math.abs(await widthRatio() - 0.78) < 0.03);
      await $("[data-command=redo]").click();
      assert.equal(await source(), replacement);
      assert(Math.abs(await widthRatio() - 0.4) < 0.03);
    }
  } finally { await browser.close(); }
});
