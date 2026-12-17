import assert from "node:assert/strict";

const source = String.raw`\documentclass{article}
\begin{document}
\begin{tabular}{ll}
A & B \\
X &  \\
Y & Z \\
\end{tabular}
\end{document}`;

export async function checkEmptyRow(page) {
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  const table = page.locator(".ProseMirror table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "tabular begins with exact source");

  const populated = table.locator("tr").nth(1).locator("td").nth(0);
  await populated.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const emptySource = source.replace("X", "");
  assert.equal(await page.evaluate(() => window.currentText()), emptySource, "Backspace clears the row's only populated cell");

  await table.locator("tr").nth(2).locator("td").nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const otherEdit = emptySource.replace("Y & Z", "Y & Z!");
  await page.waitForTimeout(1100); // Separate the host undo groups.
  assert.equal(await page.evaluate(() => window.currentText()), otherEdit, "another row remains editable after the first row is cleared");

  await table.locator("tr").nth(1).locator("td").nth(0).click();
  await page.keyboard.type("X");
  const retyped = source.replace("Y & Z", "Y & Z!");
  assert.equal(await page.evaluate(() => window.currentText()), retyped, "retyping preserves the space before the column delimiter");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), otherEdit, "undo removes the retyped cell text and retains the other row edit");
}
