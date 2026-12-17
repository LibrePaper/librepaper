import assert from "node:assert/strict";

export async function checkTableSpaces(page) {
  const grid = (cell, last = "b     ") =>
    `+-------+-------+\n| Name  | Notes |\n+=======+=======+\n| Alpha |${cell}|\n+-------+-------+\n| Beta  | ${last}|\n+-------+-------+\n`;
  await page.evaluate(source => window.mountCustomPaper("markdown", source), grid("       "));
  let table = page.locator(".ProseMirror table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), grid("       "));
  await table.locator("tr").nth(1).locator("td").nth(1).click();
  await page.keyboard.type(" ");
  assert.equal(await page.evaluate(() => window.currentText()), grid("       "), "grid padding absorbs a typed space");
  await table.locator("tr").nth(2).locator("td").nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("c");
  assert.equal(await page.evaluate(() => window.currentText()), grid("       ", "bc    "), "grid cell spends one padding space on typed text");
  await page.waitForTimeout(1100); // Separate the two cell edits in host undo history.
  await table.locator("tr").nth(1).locator("td").nth(1).click();
  await page.keyboard.type("x");
  assert.equal(await page.evaluate(() => window.currentText()), grid("  x    ", "bc    "));
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), grid("       ", "bc    "), "undo restores the grid cell's padding");

  const simple = "Item     Note     Price\n-------  -------  -------\nApple             1.20\nPear     ripe     0.85\n";
  await page.evaluate(source => window.mountCustomPaper("markdown", source), simple);
  table = page.locator(".ProseMirror table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), simple);
  await table.locator("tr").nth(1).locator("td").nth(1).click();
  await page.keyboard.type(" ");
  assert.equal(await page.evaluate(() => window.currentText()), simple, "simple-table padding absorbs a typed space");
  await page.keyboard.type("x");
  assert.equal(await page.evaluate(() => window.currentText()), "Item     Note     Price\n-------  -------  -------\nApple      x      1.20\nPear     ripe     0.85\n");
  await table.locator("tr").nth(2).locator("td").nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("r");
  assert.equal(await page.evaluate(() => window.currentText()), "Item     Note     Price\n-------  -------  -------\nApple      x      1.20\nPear     riper    0.85\n");
}
