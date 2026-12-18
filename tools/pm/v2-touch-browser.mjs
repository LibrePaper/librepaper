import assert from "node:assert/strict";

/** Integrated app controls and native touch hit testing in Chromium's mobile context. */
export async function checkV2Touch(page) {
  const browser = page.context().browser();
  assert.equal(browser?.browserType().name(), "chromium", "V2 touch trial requires Chromium");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mobile = await context.newPage();
  const sourceIs = async expected => {
    await mobile.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await mobile.evaluate(() => window.currentText()), expected);
  };
  const fits = async label => {
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${label}: no page overflow`);
  };
  try {
    mobile.setDefaultTimeout(10000);
    const url = new URL(page.url());
    url.searchParams.set("visual", "v2");
    await mobile.goto(url.href);
    await mobile.evaluate(() => {
      const meta = document.querySelector('meta[name="viewport"]') ?? document.head.appendChild(document.createElement("meta"));
      meta.name = "viewport";
      meta.content = "width=device-width, initial-scale=1";
    });
    await mobile.waitForFunction(() => innerWidth === 390 && typeof window.mountCustomPaper === "function");
    assert.equal(new URL(mobile.url()).searchParams.get("visual"), "v2");
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      const opaque = format === "latex" ? String.raw`\unknown{kept}` : format === "typst" ? "#unknown(kept)" : "``kept``";
      const source = `Anchor prose.\n\nBefore ${opaque} after.\n\nClosing prose.`;
      await mobile.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await mobile.locator(".pm-paper .pmv2-content").waitFor({ state: "visible" });
      await sourceIs(source);
      const point = await mobile.evaluate(() => {
        const view = document.querySelector(".pm-paper").pmV2.view;
        let position = null;
        view.state.doc.descendants((node, at) => {
          if (position == null && node.isText && node.text.startsWith("Anchor prose.")) position = at + "Anchor".length;
        });
        if (position == null) return null;
        const box = view.coordsAtPos(position);
        return { x: box.left, y: (box.top + box.bottom) / 2 };
      });
      assert.equal(Boolean(point), true, `${format}: authored touch target exists`);
      await mobile.touchscreen.tap(point.x, point.y);
      await mobile.keyboard.type("X");
      await sourceIs(source.replace("Anchor", "AnchorX"));
      await mobile.getByRole("button", { name: "Undo", exact: true }).tap();
      await sourceIs(source);
      await fits(format);

      await mobile.locator(".pmv2-content .pmv2-opaque").filter({ hasText: "kept" }).tap();
      const dialog = mobile.locator(".pmv2-source-overlay[open]"), input = dialog.locator("textarea");
      await dialog.waitFor({ state: "visible" });
      assert.equal(await input.inputValue(), opaque);
      const geometry = await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1 && element.scrollWidth <= element.clientWidth + 1;
      });
      assert.equal(geometry, true, `${format}: source dialog fits mobile viewport`);
      await input.tap();
      await input.fill(opaque.replace("kept", "revised"));
      await dialog.locator('[data-pmv2-object="apply"]').tap();
      await dialog.waitFor({ state: "hidden" });
      await sourceIs(source.replace(opaque, opaque.replace("kept", "revised")));
      await mobile.getByRole("button", { name: "Undo", exact: true }).tap();
      await sourceIs(source);
      await fits(`${format} source edit`);
    }
    const table = "| Name | Value |\n| --- | --- |\n| Alpha | Beta |";
    const tableSource = `Before.\n\n${table}\n\nAfter.`;
    await mobile.evaluate(source => window.mountCustomPaper("markdown", source), tableSource);
    await mobile.locator(".pmv2-content").waitFor({ state: "visible" });
    await sourceIs(tableSource);
    const pencil = mobile.locator(".pmv2-content .pmv2-sourced > .pmv2-figure-source");
    const target = await pencil.evaluate(element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height, inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight };
    });
    assert(target.width >= 44 && target.height >= 44, `table pencil has a 44px touch target: ${JSON.stringify(target)}`);
    assert.equal(target.inside, true, "table pencil stays inside the mobile viewport");
    await pencil.tap();
    const tableDialog = mobile.locator(".pmv2-source-overlay[open]"), tableInput = tableDialog.locator("textarea");
    await tableDialog.waitFor({ state: "visible" });
    assert.equal(await tableInput.inputValue(), table);
    const font = await tableInput.evaluate(element => ({ coarse: matchMedia("(pointer: coarse)").matches, size: parseFloat(getComputedStyle(element).fontSize) }));
    assert.equal(font.coarse, true, "mobile trial uses a coarse pointer");
    assert(font.size >= 16, `coarse-pointer source textarea avoids small text (${font.size}px)`);
    await tableDialog.locator('[data-pmv2-object="cancel"]').tap();
    await sourceIs(tableSource);
    await fits("table source dialog");
  } finally {
    await context.close();
  }
}
