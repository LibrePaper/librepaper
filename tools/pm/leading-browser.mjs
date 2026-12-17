import assert from "node:assert/strict";

const cases = [
  { format: "markdown", source: "**First**\n\nThird", prefix: "", bold: "**First**" },
  { format: "latex", source: String.raw`\textbf{First}` + "\n\nThird", prefix: "", bold: String.raw`\textbf{First}` },
  { format: "typst", source: "*First*\n\nThird", prefix: "", bold: "*First*" },
  { format: "quarto", source: "# Head\n\n**First**\n\nThird", prefix: "# Head\n\n", bold: "**First**" },
];

export async function checkLeading(page) {
  for (const { format, source, prefix, bold } of cases) {
    await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} mounts exact source`);
    assert(await page.evaluate(() => window.caretAt("First")), `${format} caret is placed before bold text`);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} pending paragraph has not changed native source`);
    await page.keyboard.type("X");
    const afterX = `${prefix}X\n\n${bold}\n\nThird`;
    assert.equal(await page.evaluate(() => window.currentText()), afterX, `${format} typed prose precedes unchanged bold text`);
    await page.waitForTimeout(1100);
    await page.keyboard.type(" Y");
    const afterY = `${prefix}X Y\n\n${bold}\n\nThird`;
    assert.equal(await page.evaluate(() => window.currentText()), afterY, `${format} second typing stays in the new paragraph`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), afterX, `${format} undo removes only the second typing group`);
    await page.keyboard.type(" Y");
    assert.equal(await page.evaluate(() => window.currentText()), afterY, `${format} retyping restores exact source`);
  }
  for (const [format, source, prefix] of [
    ["markdown", "# Heading\n\nFirst paragraph.\n\nAfter.", "# Heading\n\n"],
    ["quarto", "---\ntitle: Sample\n---\n\n# Heading\n\nFirst paragraph.\n\nAfter.", "---\ntitle: Sample\n---\n\n# Heading\n\n"],
  ]) {
    await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert(await page.evaluate(() => window.caretAt("First paragraph.")), `${format} caret is placed before plain prose`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("X");
    const afterX = `${prefix}X\n\nFirst paragraph.\n\nAfter.`;
    assert.equal(await page.evaluate(() => window.currentText()), afterX, `${format} pending paragraph appears after heading`);
  }
}
