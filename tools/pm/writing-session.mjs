import assert from "node:assert/strict";
import { publishWriting } from "./writing-fixtures.mjs";
import { checkStructure } from "./writing-structure.mjs";
import { checkEquation } from "./writing-equation.mjs";

import { until } from "../../web/tests/helpers/deployment.mjs";

/** Run complete writing-session interactions from both starting modes. */
export async function checkWriting(page, deployment, format, snapshot, v2Review = false, reviewUrl = value => value) {
  assert.ok(["latex", "typst"].includes(format), `Unsupported writing format: ${format}`);
  const variants = format === "typst" ? ["custom", "builtin", "duplicate"] : ["custom"];
  const visual = page.getByRole("switch", { name: "Visual mode" });

  for (const variant of variants) {
    for (const startingMode of ["source", "visual"]) {
      const published = await publishWriting(deployment, format, variant);
      const url = new URL(`/docs/${published.slug}`, deployment.browserBase);
      console.log(format, variant, startingMode);
      await page.goto(reviewUrl(url.href));
      const surface = page.locator(v2Review ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror");
      const reopen = async expected => {
        if (!v2Review) return;
        await page.goto(reviewUrl(url.href));
        await visual.waitFor();
        if (await visual.getAttribute("aria-checked") !== "true") await visual.click();
        await surface.waitFor({ state: "visible" });
        await page.waitForFunction(expected => document.querySelector(".cm-content")?.cmTile?.root?.view.state.doc.toString() === expected, expected);
        assert.equal(await page.locator(".cm-content").evaluate(node => node.cmTile.root.view.state.doc.toString()), expected, `${format}/${variant}: reopened source bytes`);
      };
      await visual.waitFor();
      if (startingMode === "source") {
        if (await visual.getAttribute("aria-checked") === "true") await visual.click();
        const paragraph = page.locator(".cm-content .cm-line").filter({hasText: "This section provides context"});
        await paragraph.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" More.");
        await page.keyboard.press("Control+z");
        assert.equal(await paragraph.textContent(), "This section provides context for the study.");
      }
      if (await visual.getAttribute("aria-checked") !== "true") await visual.click();
      await surface.waitFor();
      await surface.locator(v2Review ? ".pmv2-figure > img" : ".pm-figure img").evaluate(async img => { await img.decode(); });
      if (variant === "duplicate") {
        assert.equal(await surface.locator(".pm-container-body").count(), 0);
        if (v2Review) await surface.locator(".pmv2-opaque").filter({ hasText: "#assumption[Independence]" }).first().click();
        else {
          const atom = surface.locator(".pm-raw-frame").first();
          await atom.locator(".pm-frame-action").click();
        }
        const dialog = page.locator(v2Review ? ".pmv2-source-overlay[open]" : ".pm-object-editor[open]");
        assert.match(await dialog.locator("textarea").inputValue(), /^#assumption\[Independence\]/);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        assert.equal((await snapshot(published.slug))["main.typ"], published.source);
        await reopen(published.source);
        continue;
      }
      const structured = await checkStructure(page, format, published.source, variant, v2Review);
      const edited = await checkEquation(page, format, structured, v2Review);
      const main = format === "latex" ? "main.tex" : "main.typ";
      await until("writing session persisted", async () => { assert.equal((await snapshot(published.slug))[main], edited); return true; }, 5000);
      const files = await snapshot(published.slug);
      assert.equal(files[main], edited, `${format}/${variant} persisted exact native source`);
      assert.ok(files["refs.bib"]?.includes("smith2020"));
      await reopen(edited);
    }
  }
}
