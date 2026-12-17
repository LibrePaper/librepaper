import assert from "node:assert/strict";

/** App bridge: shared Vim motions, guarded V2 edits and native host history. */
export async function checkV2Vim(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const caret = async (text, offset = 0) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(text)) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const rect = view.coordsAtPos(position);
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    }, { text, offset });
    assert.ok(point);
    await page.mouse.click(point.x, point.y);
  };
  const selectedParagraph = () => page.evaluate(() => {
    const selection = document.querySelector(".pm-paper").pmV2.view.state.selection;
    return selection.$from.parent.textContent;
  });
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const math = format === "latex" ? "\\[x^2\\]" : format === "typst" ? "$ x^2 $" : "$$x^2$$";
    const source = `Alpha prose.\n\nBeta prose.\n\nGamma prose.\n\n${math}\n\nDelta prose.`;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "vim"), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caret("Alpha");
    await page.keyboard.press("2");
    await page.keyboard.press("j");
    assert.equal(await selectedParagraph(), "Gamma prose.");
    await page.keyboard.press("k");
    assert.equal(await selectedParagraph(), "Beta prose.");
    await sourceIs(source);
    await page.keyboard.press("i");
    await page.keyboard.type("X");
    const edited = source.replace("Beta", "XBeta");
    await sourceIs(edited);
    await page.keyboard.press("Escape");
    await page.keyboard.press("u");
    await sourceIs(source);
    await page.keyboard.press("Control+r");
    await sourceIs(edited);
    // Starting next to an opaque display must still reach surrounding prose.
    await caret("Gamma");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    assert.equal(await selectedParagraph(), "Delta prose.");
    await page.keyboard.press("k");
    await page.keyboard.press("k");
    assert.equal(await selectedParagraph(), "Gamma prose.");
    await sourceIs(edited);
    // Runtime opt-out restores ordinary input without rebuilding the app pane.
    await page.evaluate(() => window.editorComponent().$set({ keys: "default" }));
    await caret("Delta");
    await page.keyboard.type("Y");
    await sourceIs(edited.replace("Delta", "YDelta"));
    await page.evaluate(() => window.editorComponent().$set({ keys: "vim" }));
    await caret("Alpha");
    await page.keyboard.press("j");
    assert.equal(await selectedParagraph(), "XBeta prose.");
    await sourceIs(edited.replace("Delta", "YDelta"));
  }
}
