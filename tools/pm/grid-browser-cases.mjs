import assert from "node:assert/strict";

const typst = `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, stroke: 2pt), [Gamma], [Delta])`;
const quarto = `::: {.list-table}\n\n- - Fruit\n  - Price\n\n- - Apple\n  - 1.20\n:::\n`;
const quartoCardCell = `::: {.card title="Analysis notes"}\n\n\`\`\`{r}\n#| title: "Cell summary"\n#| echo: false\nmean(c(1, 2, 3))\n\`\`\`\n\nCard body.\n\n:::\n`;
const markdownFencedDiv = `::: {.note}\n\nA sentence at the end of this div.\n\n:::\n`;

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
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const clearedQuarto = quarto.replace("Apple", "");
  assert.equal(await page.evaluate(() => window.currentText()), clearedQuarto, "clearing a list-table cell removes only its native text");
  assert(await table.isVisible(), "list-table remains mounted after its cell is emptied");
  assert.equal(await table.locator("td, th").count(), 4, "empty cell does not change table structure");
  await page.waitForTimeout(1100); // Separate the deletion and typing undo groups.
  await page.keyboard.type("Apple");
  assert.equal(await page.evaluate(() => window.currentText()), quarto, "retyping restores exact list-table source");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), clearedQuarto, "undo removes retyped cell text and preserves the empty cell");
  await page.keyboard.type("Apple");
  assert.equal(await page.evaluate(() => window.currentText()), quarto, "list-table cell can be retyped after undo");
  await page.waitForTimeout(1100); // Keep the punctuation edit independent.

  await apple.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const editedQuarto = quarto.replace("Apple", "Apple!");
  assert.equal(await page.evaluate(() => window.currentText()), editedQuarto, "typing edits a Quarto list-table cell");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quarto, "undo restores exact Quarto list-table source");

  await page.evaluate(source => window.mountCustomPaper("quarto", source), quartoCardCell);
  const card = page.locator(".ProseMirror .pm-quarto-card");
  await card.waitFor({ state: "visible" });
  const title = card.locator(":scope > .pm-env-heading > span");
  await title.waitFor({ state: "visible" });
  assert.equal(await title.textContent(), "Analysis notes", "the card title is a visible header in Visual DOM");
  const cardText = await card.innerText();
  assert.doesNotMatch(cardText, /title=|echo:|\{r\}/, "card source attributes stay hidden from the Visual DOM");
  const cardBody = card.locator(":scope > .pm-container-body > p").filter({ hasText: "Card body." });
  await cardBody.waitFor({ state: "visible" });
  await cardBody.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const editedCardBody = quartoCardCell.replace("Card body.", "Card body. Updated.");
  assert.equal(await page.evaluate(() => window.currentText()), editedCardBody, "the first typed space after card body prose is preserved in Quarto source");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quartoCardCell, "undo restores exact Quarto card body whitespace");

  const caption = card.locator(".pm-quarto-cell-caption");
  await caption.waitFor({ state: "visible" });
  assert.equal(await caption.textContent(), "Cell summary", "the executable cell title is a visible editable caption");
  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const editedCell = quartoCardCell.replace("Cell summary", "Cell summary!");
  assert.equal(await page.evaluate(() => window.currentText()), editedCell, "typing in the executable cell caption updates exact Quarto source");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quartoCardCell, "undo restores the exact card and executable cell source");

  await page.evaluate(source => window.mountCustomPaper("markdown", source), markdownFencedDiv);
  const div = page.locator('.ProseMirror .pm-container[data-env="markdown-div"]');
  await div.waitFor({ state: "visible" });
  const divBody = div.locator(":scope > .pm-container-body > p");
  await divBody.waitFor({ state: "visible" });
  await divBody.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const editedMarkdownDiv = markdownFencedDiv.replace("div.", "div. Updated.");
  assert.equal(await page.evaluate(() => window.currentText()), editedMarkdownDiv, "the first typed space after Markdown div prose is preserved");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), markdownFencedDiv, "undo restores exact Markdown fenced div source");
}
