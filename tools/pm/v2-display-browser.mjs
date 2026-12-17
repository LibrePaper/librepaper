import assert from "node:assert/strict";

/** Real app toolbar, V2 source overlay and host undo for inserted equations. */
export async function checkV2Display(page) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => { const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url); });
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  };
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      const source = "Before selected after.\n\nFollowing.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const from = source.indexOf("selected");
      await page.evaluate(from => window.editorComponent().selectIn(window.activeFile(), from, from + 8), from);
      const button = page.getByRole("button", { name: "Display equation", exact: true });
      assert.equal(await button.isEnabled(), true);
      await button.click();
      const overlay = page.locator(".pmv2-source-overlay"), input = overlay.locator("textarea");
      await overlay.waitFor({ state: "visible" });
      const raw = format === "latex" ? "\\begin{equation}\nx\n\\end{equation}" : format === "typst" ? "$\nx\n$" : "$$\nx\n$$";
      assert.equal(await input.inputValue(), raw);
      assert.equal(await input.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), "x");
      const inserted = source.replace("selected", () => `\n\n${raw}\n\n`);
      await sourceIs(inserted);
      await page.keyboard.type("y^2");
      await overlay.locator('[data-pmv2-object="apply"]').click();
      const revised = inserted.replace(raw, () => raw.replace("\nx\n", "\ny^2\n"));
      await sourceIs(revised);
      await page.keyboard.press("Control+z");
      await sourceIs(inserted);
      await page.keyboard.press("Control+z");
      await sourceIs(source);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(inserted);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(revised);
      const following = revised.indexOf("Following") + 9;
      await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(), at, at), following);
      await page.keyboard.type("X");
      await sourceIs(revised.replace("Following", "FollowingX"));
    }
  } finally { await page.evaluate(url => history.replaceState(null, "", url), originalUrl); }
}
