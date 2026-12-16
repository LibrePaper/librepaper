import assert from "node:assert/strict";

/** Browser coverage for deleting native table and display-math blocks. */
export async function runCases(page) {
  const source = "Before table.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nBetween blocks.\n\n$$\nx + 1\n$$\n\nAfter equation.\n";
  await page.evaluate(value => window.mountCustomPaper("markdown", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const table = editor.locator(".pm-table-grid");
  await table.waitFor({ state: "visible" });
  await table.locator("td, th").first().click();
  await table.locator("xpath=ancestor::*[contains(@class, 'pm-table-frame') or contains(@class, 'pm-container') and @data-env][1]").locator(".pm-frame-action").first().click();
  await page.locator("dialog.pm-frame-source-editor").waitFor();
  await page.locator("[data-pm-delete-block]").click();
  assert.equal(await editor.locator(".pm-table-grid").count(), 0, "table block deleted");
  assert.equal(await page.evaluate(() => window.currentText()), source.replace("| A | B |\n|---|---|\n| 1 | 2 |\n\n", ""), "table deletion preserves surrounding text");
  await page.keyboard.press("Control+z");
  await table.waitFor({ state: "visible" });

  const equation = editor.locator(".pm-display-math-frame");
  await equation.waitFor({ state: "visible" });
  await equation.locator(".pm-frame-action").click();
  await page.locator("dialog.pm-object-editor").waitFor();
  await page.locator("[data-pm-delete-block]").click();
  assert.equal(await editor.locator(".pm-display-math-frame").count(), 0, "display equation block deleted");
  assert.equal(await page.evaluate(() => window.currentText()), source.replace("$$\nx + 1\n$$\n\n", ""), "equation deletion preserves exact surrounding text");
  await page.keyboard.press("Control+z");
  await equation.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo restores exact source");
}
