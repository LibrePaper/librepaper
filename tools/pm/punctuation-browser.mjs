import assert from "node:assert/strict";

const cases = [
  ["*", "\\*"],
  ["_", "\\_"],
  ["#", "\\#"],
  ["[", "\\["],
];

const paragraphText = page => page.locator(".ProseMirror p").filter({ hasText: "Before" }).last().textContent();

/** Check that Markdown-family punctuation remains plain prose after native escaping and reparse. */
export async function runCases(page) {
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto"
      ? "---\ntitle: Escaped punctuation\n---\n\nBeforeAfter.\n"
      : "BeforeAfter.\n";
    for (const [character, escaped] of cases) {
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await page.locator(".pm-paper .ProseMirror").waitFor();
      assert.equal(await page.evaluate(() => window.caretAt("BeforeAfter", 6)), true, `${format} ${character}: target paragraph is editable`);

      await page.keyboard.type(character);
      const afterPunctuation = `Before${character}After.`;
      const nativePunctuation = source.replace("BeforeAfter.", `Before${escaped}After.`);
      assert.equal(await page.evaluate(() => window.currentText()), nativePunctuation, `${format} ${character}: native punctuation is escaped`);
      assert.equal(await paragraphText(page), afterPunctuation, `${format} ${character}: escape is invisible in visual prose`);

      await page.keyboard.type("x");
      const expectedVisual = `Before${character}xAfter.`;
      const expectedNative = source.replace("BeforeAfter.", `Before${escaped}xAfter.`);
      assert.equal(await page.evaluate(() => window.currentText()), expectedNative, `${format} ${character}: following letter is retained in exact native source`);
      assert.equal(await paragraphText(page), expectedVisual, `${format} ${character}: following letter remains ordinary visual text`);

      await page.keyboard.press("Control+z");
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format} ${character}: one undo restores exact original source`);
      assert.equal(await paragraphText(page), "BeforeAfter.", `${format} ${character}: undo restores visual prose`);
    }
  }
}
