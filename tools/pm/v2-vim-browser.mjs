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
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const bold = format === "latex" ? "\\textbf{bold}" : format === "typst" ? "*bold*" : "**bold**";
    const first = "First paragraph.", middle = `Middle prefix ${bold} with $x$ content.`, last = "Last paragraph.";
    const source = [first, middle, last].join("\n\n"), deleted = [first, last].join("\n\n");
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "vim"), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caret("Middle prefix", 3);
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await sourceIs(deleted);
    await page.keyboard.press("u");
    await sourceIs(source);
    await page.keyboard.press("Control+r");
    await sourceIs(deleted);
    await caret("First paragraph", 3);
    await page.keyboard.press("p");
    await sourceIs(source);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold"], `${format}: p restores native emphasis`);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
    await page.keyboard.press("u");
    await sourceIs(deleted);
    await page.keyboard.press("Control+r");
    await sourceIs(source);

    // Seed a successful paragraph register, then refuse a heading deletion in
    // the same mounted editor. Its captured PM heading must not become a stale
    // paragraph paste, nor may it reuse the previously deleted paragraph.
    const heading = format === "latex" ? "\\section{Heading}" : `${format === "typst" ? "=" : "#"} Heading`;
    const headed = heading + "\n\n" + source, headedDeleted = heading + "\n\n" + deleted;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "vim"), { format, source: headed });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caret("Middle prefix", 3);
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await sourceIs(headedDeleted);
    await caret("Heading", 2);
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await sourceIs(headedDeleted);
    await caret("Last paragraph", 3);
    await page.keyboard.press("p");
    await sourceIs(headedDeleted);
    assert.equal(await page.locator(".pmv2-content strong").count(), 0, `${format}: refused dd cannot paste the stale rich paragraph`);
    // Neither refused action creates a host history entry.
    await page.keyboard.press("u");
    await sourceIs(headed);
    await page.keyboard.press("Control+r");
    await sourceIs(headedDeleted);
  }

  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const bold = format === "latex" ? "\\textbf{bold}" : format === "typst" ? "*bold*" : "**bold**";
    const first = `First prefix ${bold} and $y$.\nFirst continuation.`;
    const middle = "Middle first line.\nMiddle second line.\nMiddle third line.";
    const last = `Last ${bold} with $z$ paragraph.`;
    const source = [first, middle, last].join("\n\n"), deleted = [first, last].join("\n\n");
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "vim"), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caret("Middle second line", 7);
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await sourceIs(deleted);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold", "bold"], "deleting a wrapped paragraph preserves unrelated native marks");
    await page.keyboard.press("u");
    await sourceIs(source);
    await page.keyboard.press("Control+r");
    await sourceIs(deleted);
    await caret("First prefix", 3);
    await page.keyboard.press("p");
    await sourceIs(source);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold", "bold"]);
    await page.keyboard.press("u");
    await sourceIs(deleted);
    await page.keyboard.press("Control+r");
    await sourceIs(source);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  }

}
