import assert from "node:assert/strict";

const source = "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  - \n:::\n";

export async function checkQuartoSpace(page) {
  await page.evaluate(value => window.mountCustomPaper("quarto", value), source);
  const table = page.locator(".ProseMirror table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "empty list-table cell mounts exactly");

  const blank = table.locator("tr").nth(1).locator("td").nth(1);
  await blank.click();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Space");
  const padded = "::: {.list-table}\n- - Fruit\n  - Price\n- - Apple\n  -    \n:::\n";
  assert.equal(await page.evaluate(() => window.currentText()), padded, "three physical spaces are accepted within the list-table cell limit");
  await page.keyboard.press("Space");
  assert.equal(await page.evaluate(() => window.currentText()), padded, "additional physical space is refused at the limit");

  await page.waitForTimeout(1100); // Keep padding and cell text in separate host undo groups.
  await page.keyboard.type("x");
  const typed = padded.replace("  -    \n", "  -    x\n");
  assert.equal(await page.evaluate(() => window.currentText()), typed, "typing after cell padding retains the exact list-table source");
  await page.waitForTimeout(1100); // Undo the other cell independently.
  await table.locator("tr").nth(1).locator("td").nth(0).click();
  await page.keyboard.press("End");
  await page.keyboard.type("s");
  const other = typed.replace("Apple", "Apples");
  assert.equal(await page.evaluate(() => window.currentText()), other, "another cell remains editable after space input");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), typed, "undo restores the exact source before the other-cell edit");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), padded, "second undo removes the typed cell text");
}
