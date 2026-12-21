import assert from "node:assert/strict";
import { publishWriting } from "./writing-fixtures.mjs";
import { checkStructure } from "./writing-structure.mjs";
import { checkEquation } from "./writing-equation.mjs";

import { until } from "../../web/tests/helpers/deployment.mjs";

/** Run complete writing-session interactions from both starting modes. */
export async function checkWriting(page, deployment, format, snapshot) {
  assert.ok(["latex", "typst"].includes(format), `Unsupported writing format: ${format}`);
  const variants = format === "typst" ? ["custom", "builtin", "duplicate"] : ["custom"];
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");

  for (const variant of variants) {
    for (const startingMode of ["source", "visual"]) {
      const published = await publishWriting(deployment, format, variant);
      const url = new URL(`/docs/${published.slug}`, deployment.browserBase);
      console.log(format, variant, startingMode);
      await page.goto(url.href);
      const surface = page.locator(".pm-paper .compiler-visual[aria-readonly=false]");
      const reopen = async expected => {
        await page.goto(url.href);
        await visual.waitFor();
        if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
        await surface.waitFor({ state: "visible" });
        await page.waitForFunction(expected => document.querySelector(".pm-paper")?.visualEditor?.getSource() === expected, expected);
        assert.equal(await page.locator(".pm-paper").evaluate(node => node.visualEditor.getSource()), expected, `${format}/${variant}: reopened source bytes`);
      };
      await visual.waitFor();
      if (startingMode === "source") {
        if (await visual.getAttribute("aria-pressed") === "true") await page.locator("#reader-source .editor-mode-picker button[data-mode='source']").click();
        const paragraph = page.locator(".cm-content .cm-line").filter({hasText: "This section provides context"});
        await paragraph.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" More.");
        await page.keyboard.press("Control+z");
        assert.equal(await paragraph.textContent(), "This section provides context for the study.");
      }
      if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
      await surface.waitFor();
      await surface.locator("[data-rich] img").evaluate(async img => { await img.decode(); });
      if (variant === "duplicate") {
        await until("original Typst source persisted", async () => {
          assert.equal((await snapshot(published.slug))["main.typ"], published.source);
          return true;
        }, 5000);
        const repeated = surface.locator("li").filter({ hasText: "Treatment is random." });
        await repeated.nth(1).waitFor();
        assert.equal(await repeated.count(), 2, "the custom call renders its body twice");
        assert.equal(await repeated.locator("[data-editable]").count(), 0, "neither repeated source is directly writable");
        await surface.locator("p").filter({ hasText: "Independence" }).locator(".compiler-source-inline button").first().click();
        const dialog = page.locator(".pmv2-source-overlay[open]");
        assert.match(await dialog.locator("textarea").inputValue(), /^#assumption\[Independence\]/);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        assert.equal((await snapshot(published.slug))["main.typ"], published.source);
        await reopen(published.source);
        continue;
      }
      const structured = await checkStructure(page, format, published.source, variant);
      const edited = await checkEquation(page, format, structured);
      const main = format === "latex" ? "main.tex" : "main.typ";
      await until("writing session persisted", async () => { assert.equal((await snapshot(published.slug))[main], edited); return true; }, 5000);
      const files = await snapshot(published.slug);
      assert.equal(files[main], edited, `${format}/${variant} persisted exact native source`);
      assert.ok(files["refs.bib"]?.includes("smith2020"));
      await reopen(edited);
    }
  }
}
