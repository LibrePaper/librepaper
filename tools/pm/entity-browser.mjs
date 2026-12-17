import assert from "node:assert/strict";

const bodies = {
  markdown: "Paragraph &copy; and \\$5.\n\nLiteral: end\n\nLater block.",
  quarto: "---\ntitle: Entities\n---\n\nParagraph &copy; and \\$5.\n\nLiteral: end\n\nLater block.",
};

export async function checkEntity(page) {
  for (const [format, source] of Object.entries(bodies)) {
    await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} opens with exact entity source`);
    assert(await page.evaluate(() => window.caretAt("©", 1)), `${format} displays the copyright entity`);
    await page.keyboard.type("X");
    let expected = source.replace("&copy;", "&copy;X");
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${format} typing beside the entity preserves its spelling`);
    assert(await page.evaluate(() => window.caretAt("$5", 2)), `${format} displays escaped dollar text`);
    await page.keyboard.type("Y");
    expected = expected.replace("\\$5", "\\$5Y");
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${format} typing beside escaped dollar preserves its source`);

    assert(await page.evaluate(() => window.caretAt("Literal: ", 9)), `${format} places caret after the literal prefix`);
    for (const character of "&copy;") await page.keyboard.type(character);
    const literalExpected = source.replace("&copy;", "&copy;X").replace("\\$5", "\\$5Y").replace("Literal: ", "Literal: &copy;");
    assert.equal(await page.evaluate(() => window.currentText()), literalExpected, `${format} typed entity spelling is retained literally`);

    await page.waitForTimeout(1100); // Start an independent undo group.
    await page.evaluate(() => window.caretAt("Later block.", 12));
    await page.keyboard.type("!");
    const later = literalExpected.replace("Later block.", "Later block.!");
    assert.equal(await page.evaluate(() => window.currentText()), later, `${format} later block edit preserves both entities`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), literalExpected, `${format} undo restores exact source before later edit`);
  }
}
