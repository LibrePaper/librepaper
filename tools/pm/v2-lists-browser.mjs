import assert from "node:assert/strict";

/** Existing signed-in app harness; real V2 toolbar clicks and host undo. */
export async function checkV2Lists(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    for (const ordered of [false, true]) {
      const style = format === "latex" ? "\\textbf{Bold}" : format === "typst" ? "#strong[Bold]" : "**Bold**";
      const source = `Before ${style} after.\n\nFollowing.`;
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const point = await page.evaluate(() => {
        const view = document.querySelector(".pm-paper").pmV2.view;
        const bounds = view.coordsAtPos(4);
        return { x: bounds.left, y: (bounds.top + bounds.bottom) / 2 };
      });
      await page.mouse.click(point.x, point.y);
      // Toolbar order is shared with the translated V1 command catalogue.
      const button = page.locator(".pm-app-toolbar button").filter({ hasText: ordered ? "1≡" : "•≡" });
      assert.equal(await button.isEnabled(), true);
      await button.click();
      const marker = format === "latex" ? "\\item " : ordered ? format === "typst" ? "+ " : "1. " : "- ";
      const environment = ordered ? "enumerate" : "itemize";
      const body = source.split("\n\n")[0];
      const expected = (format === "latex" ? `\\begin{${environment}}\n` : "") + marker + body +
        (format === "latex" ? `\n\\end{${environment}}` : "") + "\n\nFollowing.";
      await sourceIs(expected);
      await page.keyboard.type("X");
      await sourceIs(expected.replace("Before", "BefXore"));
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(expected);
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source);
    }
  }
}
