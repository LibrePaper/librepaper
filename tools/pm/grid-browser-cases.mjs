import assert from "node:assert/strict";

const typst = `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, stroke: 2pt), [Gamma], [Delta])`;
const quarto = `::: {.list-table}\n\n- - Fruit\n  - Price\n\n- - Apple\n  - 1.20\n:::\n`;

export async function checkGridEditing(page) {
  await page.evaluate(source => window.mountCustomPaper("typst", source), typst);
  const grid = page.locator(".ProseMirror table.pm-layout-grid");
  await grid.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), typst, "Typst grid.vline source is preserved on mount");
  const rules = await grid.locator("td").evaluateAll(cells => cells.map(cell => {
    const style = getComputedStyle(cell);
    return [style.borderLeftWidth, style.borderRightWidth, style.borderLeftStyle, style.borderRightStyle];
  }));
  assert(rules.some(rule => (parseFloat(rule[0]) > 0 && rule[2] !== "none") || (parseFloat(rule[1]) > 0 && rule[3] !== "none")), "Typst grid.vline renders a visible cell border");
  const gamma = grid.locator("td").filter({ hasText: "Gamma" }).first();
  await gamma.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const editedTypst = typst.replace("Gamma", "Gamma!");
  assert.equal(await page.evaluate(() => window.currentText()), editedTypst, "typing edits the native cell while retaining grid.vline");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), typst, "undo restores exact Typst grid source");

  await page.evaluate(source => window.mountCustomPaper("quarto", source), quarto);
  const table = page.locator(".ProseMirror table").filter({ hasText: "Fruit" }).first();
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), quarto, "Quarto list-table source is preserved on mount");
  const apple = table.locator("td").filter({ hasText: "Apple" }).first();
  await apple.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const editedQuarto = quarto.replace("Apple", "Apple!");
  assert.equal(await page.evaluate(() => window.currentText()), editedQuarto, "typing edits a Quarto list-table cell");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quarto, "undo restores exact Quarto list-table source");
}
